'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const npmClient = require('./npm-client');
const configManager = require('./config-manager');

function getExtensionsDir() {
    return path.join(Editor.Project.path, 'extensions');
}

function getDirName(name) {
    // Strip scope prefix: @scope/ext-name → ext-name
    if (name.startsWith('@') && name.includes('/')) {
        return name.split('/').pop();
    }
    return name;
}

function ensureDir(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

function rimraf(dirPath) {
    if (!fs.existsSync(dirPath)) return;
    if (typeof fs.rmSync === 'function') {
        fs.rmSync(dirPath, { recursive: true, force: true });
    } else {
        // Fallback for older Node.js
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                rimraf(fullPath);
            } else {
                fs.unlinkSync(fullPath);
            }
        }
        fs.rmdirSync(dirPath);
    }
}

function copyDir(src, dest) {
    ensureDir(dest);
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
            copyDir(srcPath, destPath);
        } else {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

/**
 * Install a package from the registry.
 * Full flow: getInfo → determine version → temp dir → download → extract → move → update config → cleanup
 */
async function install(name, version, registry) {
    const config = configManager.load();
    const reg = registry || configManager.getPrimaryRegistryUrl(config);
    const opts = {};
    const auth = configManager.getAuthForRegistry(config, reg);
    if (auth) opts.auth = auth;

    // Step 1: Get package metadata
    const info = await npmClient.getPackageInfo(name, reg, opts);

    // Step 2: Determine target version
    const targetVersion = version || info.latest;
    const versionData = info.allVersions[targetVersion];
    if (!versionData) {
        throw new Error(`Version ${targetVersion} not found for ${name}`);
    }

    const tarballUrl = versionData.dist && versionData.dist.tarball;
    if (!tarballUrl) {
        throw new Error(`No tarball URL found for ${name}@${targetVersion}`);
    }

    // Step 3: Create temp directory
    const tmpDir = path.join(os.tmpdir(), `cocos-npm-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`);
    ensureDir(tmpDir);

    try {
        // Step 4: Download tarball
        const tarballPath = path.join(tmpDir, 'package.tgz');
        await npmClient.downloadTarball(tarballUrl, tarballPath, opts);

        // Step 5: Extract tarball using system tar
        execSync(`tar -xzf "${tarballPath}" -C "${tmpDir}"`, { stdio: 'pipe' });

        // Step 6: Read extracted package.json to determine directory name
        const packageDir = path.join(tmpDir, 'package');
        let extName;
        try {
            const pkgJsonPath = path.join(packageDir, 'package.json');
            const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
            extName = getDirName(pkgJson.name || name);
        } catch (e) {
            extName = getDirName(name);
        }

        // Step 7: Move to extensions directory
        const extensionsDir = getExtensionsDir();
        ensureDir(extensionsDir);
        const destDir = path.join(extensionsDir, extName);

        // Remove existing if present
        if (fs.existsSync(destDir)) {
            rimraf(destDir);
        }

        // Try rename first (fast), fall back to copy (cross-partition)
        try {
            fs.renameSync(packageDir, destDir);
        } catch (e) {
            copyDir(packageDir, destDir);
        }

        // Step 8: Update config
        configManager.addPackage(name, targetVersion, reg);

        return {
            success: true,
            name,
            version: targetVersion,
            extName,
            path: destDir,
        };
    } finally {
        // Step 9: Cleanup temp directory
        try {
            rimraf(tmpDir);
        } catch (e) {
            console.warn(`[cocos-npm-manager] Failed to cleanup temp dir: ${e.message}`);
        }
    }
}

/**
 * Uninstall an extension.
 */
function uninstall(name) {
    const dirName = getDirName(name);
    const extDir = path.join(getExtensionsDir(), dirName);

    if (fs.existsSync(extDir)) {
        rimraf(extDir);
    }

    configManager.removePackage(name);

    return { success: true, name };
}

/**
 * Update an extension to a specific version.
 */
async function update(name, version) {
    const config = configManager.load();
    const pkgRecord = config.packages && config.packages[name];
    const registry = (pkgRecord && pkgRecord.registry) || configManager.getPrimaryRegistryUrl(config);

    // Remove old extension directory
    const dirName = getDirName(name);
    const extDir = path.join(getExtensionsDir(), dirName);
    if (fs.existsSync(extDir)) {
        rimraf(extDir);
    }

    // Reinstall with the new version
    return await install(name, version, registry);
}

/**
 * Get all installed extensions (merge config records + local filesystem scan).
 */
function getInstalled() {
    const config = configManager.load();
    const packages = config.packages || {};
    const extensionsDir = getExtensionsDir();
    const result = [];
    const seen = {};

    // Config-recorded packages
    for (const [name, record] of Object.entries(packages)) {
        const dirName = getDirName(name);
        const extDir = path.join(extensionsDir, dirName);
        const exists = fs.existsSync(extDir);
        let localVersion = '';
        let description = '';
        let author = '';
        let releaseNote = '';

        if (exists) {
            try {
                const pkgJson = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf-8'));
                localVersion = pkgJson.version || '';
                description = pkgJson.description || '';
                author = npmClient.extractAuthor(pkgJson);
                releaseNote = pkgJson.releaseNote || '';
            } catch (e) { /* ignore */ }
        }

        result.push({
            name,
            version: localVersion || record.version,
            configVersion: record.version,
            description,
            author,
            releaseNote,
            dirName,
            source: 'managed',
            exists,
            installedAt: record.installedAt || '',
            registry: record.registry || configManager.getPrimaryRegistryUrl(config),
        });
        seen[dirName] = true;
    }

    // Local-only extensions (not in config)
    if (fs.existsSync(extensionsDir)) {
        const entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (seen[entry.name]) continue;

            const pkgJsonPath = path.join(extensionsDir, entry.name, 'package.json');
            if (!fs.existsSync(pkgJsonPath)) continue;

            try {
                const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
                result.push({
                    name: pkgJson.name || entry.name,
                    version: pkgJson.version || '',
                    description: pkgJson.description || '',
                    author: npmClient.extractAuthor(pkgJson),
                    releaseNote: pkgJson.releaseNote || '',
                    dirName: entry.name,
                    source: 'local-only',
                    exists: true,
                    installedAt: '',
                    registry: '',
                });
            } catch (e) { /* ignore */ }
        }
    }

    return result;
}

/**
 * Scan local extensions directory (filesystem only, no config dependency).
 */
function scanLocalExtensions() {
    const extensionsDir = getExtensionsDir();
    const result = [];

    if (!fs.existsSync(extensionsDir)) return result;

    const entries = fs.readdirSync(extensionsDir, { withFileTypes: true });
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;

        const pkgJsonPath = path.join(extensionsDir, entry.name, 'package.json');
        if (!fs.existsSync(pkgJsonPath)) continue;

        try {
            const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
            result.push({
                name: pkgJson.name || entry.name,
                version: pkgJson.version || '',
                description: pkgJson.description || '',
                author: npmClient.extractAuthor(pkgJson),
                releaseNote: pkgJson.releaseNote || '',
                dirName: entry.name,
            });
        } catch (e) { /* ignore */ }
    }

    return result;
}

/**
 * Check for updates on all managed extensions.
 */
async function checkUpdates() {
    const config = configManager.load();
    const packages = config.packages || {};
    const extensionsDir = getExtensionsDir();
    const updates = [];

    for (const [name, record] of Object.entries(packages)) {
        try {
            // Prefer actual disk version over config version
            let localVersion = record.version;
            const dirName = getDirName(name);
            const pkgJsonPath = path.join(extensionsDir, dirName, 'package.json');
            if (fs.existsSync(pkgJsonPath)) {
                try {
                    const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
                    if (pkgJson.version) localVersion = pkgJson.version;
                } catch (e) { /* use config version */ }
            }

            const registry = record.registry || configManager.getPrimaryRegistryUrl(config);
            const opts = {};
            const auth = configManager.getAuthForRegistry(config, registry);
            if (auth) opts.auth = auth;
            const info = await npmClient.getPackageInfo(name, registry, opts);

            if (info.latest && npmClient.compareSemver(info.latest, localVersion) > 0) {
                updates.push({
                    name,
                    localVersion,
                    latestVersion: info.latest,
                    description: info.description || '',
                    author: info.author || '',
                    versions: info.versions,
                    registry,
                });
            }
        } catch (e) {
            console.warn(`[cocos-npm-manager] Failed to check update for ${name}: ${e.message}`);
        }
    }

    return updates;
}

/**
 * Restore all packages from config.
 */
async function restore() {
    const config = configManager.load();
    const packages = config.packages || {};
    const results = { success: 0, failed: 0, details: [] };

    for (const [name, record] of Object.entries(packages)) {
        try {
            const registry = record.registry || configManager.getPrimaryRegistryUrl(config);
            await install(name, record.version, registry);
            results.success++;
            results.details.push({ name, version: record.version, success: true });
        } catch (e) {
            results.failed++;
            results.details.push({ name, version: record.version, success: false, error: e.message });
            console.error(`[cocos-npm-manager] Failed to restore ${name}: ${e.message}`);
        }
    }

    return results;
}

module.exports = {
    install,
    uninstall,
    update,
    getInstalled,
    scanLocalExtensions,
    checkUpdates,
    restore,
    getExtensionsDir,
    getDirName,
};
