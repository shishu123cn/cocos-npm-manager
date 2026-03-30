'use strict';

const { ipcMain } = require('electron');
const npmClient = require('./npm-client');
const extManager = require('./ext-manager');
const configManager = require('./config-manager');
const PanelManager = require('./panel-manager');

const EXT_NAME = 'cocos-npm-manager';

// In-memory job store for async install/update operations
const _jobs = {};
let _jobIdCounter = 0;

function createJob(name, version) {
    const id = `job_${Date.now()}_${++_jobIdCounter}`;
    _jobs[id] = { id, name, version, status: 'pending', result: null };
    return id;
}

module.exports = {
    load() {
        console.log(`[${EXT_NAME}] Extension loaded`);
        const m = module.exports.methods;
        ipcMain.handle('cnm:get-config',         () => m.getConfig());
        ipcMain.handle('cnm:save-registry',       (_, r) => m.saveRegistry(r));
        ipcMain.handle('cnm:save-auth',           (_, a) => m.saveAuth(a));
        ipcMain.handle('cnm:save-registries',     (_, regs) => m.saveRegistries(regs));
        ipcMain.handle('cnm:restore-packages',    () => m.restorePackages());
        ipcMain.handle('cnm:get-installed',       () => m.getInstalled());
        ipcMain.handle('cnm:search-packages',     (_, q) => m.searchPackages(q));
        ipcMain.handle('cnm:list-all-packages',   () => m.listAllPackages());
        ipcMain.handle('cnm:get-package-info',    (_, n) => m.getPackageInfo(n));
        ipcMain.handle('cnm:get-changelog',       (_, n) => m.getChangelog(n));
        ipcMain.handle('cnm:install-package',     (_, n, v) => m.installPackage(n, v));
        ipcMain.handle('cnm:start-install-job',   (_, n, v) => m.startInstallJob(n, v));
        ipcMain.handle('cnm:get-install-job',     (_, id) => m.getInstallJob(id));
        ipcMain.handle('cnm:uninstall-package',   (_, n) => m.uninstallPackage(n));
        ipcMain.handle('cnm:update-package',      (_, n, v) => m.updatePackage(n, v));
        ipcMain.handle('cnm:start-update-job',    (_, n, v) => m.startUpdateJob(n, v));
        ipcMain.handle('cnm:check-updates',       () => m.checkUpdates());
        ipcMain.handle('cnm:adopt-package',       (_, n, v) => m.adoptPackage(n, v));
    },

    unload() {
        console.log(`[${EXT_NAME}] Extension unloaded`);
        [
            'cnm:get-config', 'cnm:save-registry', 'cnm:save-auth', 'cnm:save-registries',
            'cnm:restore-packages',
            'cnm:get-installed', 'cnm:search-packages', 'cnm:list-all-packages',
            'cnm:get-package-info', 'cnm:get-changelog', 'cnm:install-package',
            'cnm:start-install-job', 'cnm:get-install-job', 'cnm:uninstall-package',
            'cnm:update-package', 'cnm:start-update-job', 'cnm:check-updates', 'cnm:adopt-package',
        ].forEach((ch) => ipcMain.removeHandler(ch));
    },

    methods: {
        openPanel() {
            PanelManager.open();
        },

        async searchPackages(query) {
            try {
                const config = configManager.load();
                const registries = config.registries || [];
                if (registries.length === 0) return [];

                let searchQuery = query || '';
                if (config.scope && searchQuery && !searchQuery.startsWith('@')) {
                    searchQuery = `${config.scope}/${searchQuery}`;
                }

                // Query all registries in parallel and merge results
                const allResults = await Promise.allSettled(
                    registries.map(async (reg) => {
                        const opts = {};
                        if (reg.auth) opts.auth = reg.auth;

                        try {
                            const results = await npmClient.search(searchQuery, reg.url, opts);
                            return results.map(p => Object.assign(p, { _registry: reg.url, _registryName: reg.name }));
                        } catch (searchErr) {
                            console.warn(`[${EXT_NAME}] search API failed on ${reg.name} (${searchErr.message}), falling back to local filter`);
                            const all = await npmClient.listAll(reg.url, opts);
                            const tagged = all.map(p => Object.assign(p, { _registry: reg.url, _registryName: reg.name }));
                            if (!searchQuery) return tagged;
                            const q = searchQuery.toLowerCase();
                            return tagged.filter((p) =>
                                (p.name || '').toLowerCase().includes(q) ||
                                (p.description || '').toLowerCase().includes(q) ||
                                (p.author || '').toLowerCase().includes(q)
                            );
                        }
                    })
                );

                // Merge and deduplicate (first registry wins for same package name)
                const seen = {};
                const merged = [];
                for (const result of allResults) {
                    if (result.status !== 'fulfilled') continue;
                    for (const pkg of result.value) {
                        if (!seen[pkg.name]) {
                            seen[pkg.name] = true;
                            merged.push(pkg);
                        }
                    }
                }
                return merged;
            } catch (err) {
                console.error(`[${EXT_NAME}] searchPackages error:`, err.message);
                return [];
            }
        },

        async listAllPackages() {
            try {
                const config = configManager.load();
                const registries = config.registries || [];
                if (registries.length === 0) return [];

                // Query all registries in parallel
                const allResults = await Promise.allSettled(
                    registries.map(async (reg) => {
                        const opts = {};
                        if (reg.auth) opts.auth = reg.auth;
                        const results = await npmClient.listAll(reg.url, opts);
                        return results.map(p => Object.assign(p, { _registry: reg.url, _registryName: reg.name }));
                    })
                );

                // Merge and deduplicate
                const seen = {};
                const merged = [];
                for (const result of allResults) {
                    if (result.status !== 'fulfilled') continue;
                    for (const pkg of result.value) {
                        if (!seen[pkg.name]) {
                            seen[pkg.name] = true;
                            merged.push(pkg);
                        }
                    }
                }
                return merged;
            } catch (err) {
                console.error(`[${EXT_NAME}] listAllPackages error:`, err.message);
                return [];
            }
        },

        async getPackageInfo(name) {
            try {
                const config = configManager.load();
                const registries = config.registries || [];

                // Check if the package has a known registry from install record
                const pkgRecord = config.packages && config.packages[name];
                if (pkgRecord && pkgRecord.registry) {
                    const auth = configManager.getAuthForRegistry(config, pkgRecord.registry);
                    const opts = {};
                    if (auth) opts.auth = auth;
                    try {
                        return await npmClient.getPackageInfo(name, pkgRecord.registry, opts);
                    } catch (e) {
                        // fall through to try all registries
                    }
                }

                // Try each registry until one succeeds
                for (const reg of registries) {
                    try {
                        const opts = {};
                        if (reg.auth) opts.auth = reg.auth;
                        return await npmClient.getPackageInfo(name, reg.url, opts);
                    } catch (e) {
                        continue;
                    }
                }
                return null;
            } catch (err) {
                console.error(`[${EXT_NAME}] getPackageInfo error:`, err.message);
                return null;
            }
        },

        async getChangelog(name) {
            try {
                const config = configManager.load();
                const registries = config.registries || [];

                // Try the package's known registry first
                const pkgRecord = config.packages && config.packages[name];
                let info = null;

                if (pkgRecord && pkgRecord.registry) {
                    const auth = configManager.getAuthForRegistry(config, pkgRecord.registry);
                    const opts = {};
                    if (auth) opts.auth = auth;
                    try {
                        info = await npmClient.getPackageInfo(name, pkgRecord.registry, opts);
                    } catch (e) { /* fall through */ }
                }

                // Try each registry until one succeeds
                if (!info) {
                    for (const reg of registries) {
                        try {
                            const opts = {};
                            if (reg.auth) opts.auth = reg.auth;
                            info = await npmClient.getPackageInfo(name, reg.url, opts);
                            if (info) break;
                        } catch (e) {
                            continue;
                        }
                    }
                }

                if (!info) return { name, changelog: [] };

                const changelog = [];
                for (const ver of info.versions) {
                    const vData = info.allVersions[ver] || {};
                    const notes = vData.releaseNote || vData.changelog || vData.changes || vData.release_notes || '';
                    const publishDate = info.time && info.time[ver] ? info.time[ver] : '';

                    changelog.push({
                        version: ver,
                        date: publishDate,
                        notes,
                    });
                }

                return { name: info.name, changelog };
            } catch (err) {
                console.error(`[${EXT_NAME}] getChangelog error:`, err.message);
                return { name, changelog: [] };
            }
        },

        async installPackage(name, version) {
            try {
                const result = await extManager.install(name, version);
                if (result && result.success) {
                    console.info(`[${EXT_NAME}] Install success: ${name} v${version}`);
                } else {
                    console.warn(`[${EXT_NAME}] Install failed: ${name} v${version} - ${(result && result.error) || 'unknown error'}`);
                }
                return result;
            } catch (err) {
                console.error(`[${EXT_NAME}] installPackage error: ${err.message}`);
                return { success: false, name, error: err.message };
            }
        },

        /**
         * Start an install job asynchronously and return the job ID immediately.
         * Use getInstallJob(jobId) to poll for completion.
         * This avoids IPC timeout issues for long-running installs.
         */
        startInstallJob(name, version) {
            const id = createJob(name, version);
            const job = _jobs[id];
            job.status = 'running';

            extManager.install(name, version).then((result) => {
                job.status = 'done';
                job.result = result;
                if (result && result.success) {
                    console.info(`[${EXT_NAME}] Install success: ${name} v${version}`);
                } else {
                    console.warn(`[${EXT_NAME}] Install failed: ${name} v${version} - ${(result && result.error) || 'unknown error'}`);
                }
            }).catch((err) => {
                console.error(`[${EXT_NAME}] installJob error: ${err.message}`);
                job.status = 'done';
                job.result = { success: false, name, error: err.message };
            });

            return { jobId: id, name, version };
        },

        /** Poll the result of a job started by startInstallJob. */
        getInstallJob(jobId) {
            const job = _jobs[jobId];
            if (!job) return { status: 'unknown', jobId };
            if (job.status === 'done') {
                // Clean up to avoid memory leak
                delete _jobs[jobId];
                return { status: 'done', result: job.result };
            }
            return { status: job.status, jobId };
        },

        async uninstallPackage(name) {
            try {
                const result = extManager.uninstall(name);
                if (result && result.success) {
                    console.info(`[${EXT_NAME}] Uninstall success: ${name}`);
                } else {
                    console.warn(`[${EXT_NAME}] Uninstall failed: ${name}`);
                }
                return result;
            } catch (err) {
                console.error(`[${EXT_NAME}] uninstallPackage error: ${err.message}`);
                return { success: false, name, error: err.message };
            }
        },

        async updatePackage(name, version) {
            try {
                const result = await extManager.update(name, version);
                if (result && result.success) {
                    console.info(`[${EXT_NAME}] Update success: ${name} v${version}`);
                } else {
                    console.warn(`[${EXT_NAME}] Update failed: ${name} v${version} - ${(result && result.error) || 'unknown error'}`);
                }
                return result;
            } catch (err) {
                console.error(`[${EXT_NAME}] updatePackage error: ${err.message}`);
                return { success: false, name, error: err.message };
            }
        },

        /**
         * Start an update job asynchronously and return the job ID immediately.
         * Poll with getInstallJob(jobId) — the same store is used for both installs and updates.
         */
        startUpdateJob(name, version) {
            const id = createJob(name, version);
            const job = _jobs[id];
            job.status = 'running';

            extManager.update(name, version).then((result) => {
                job.status = 'done';
                job.result = result;
                if (result && result.success) {
                    console.info(`[${EXT_NAME}] Update success: ${name} v${version}`);
                } else {
                    console.warn(`[${EXT_NAME}] Update failed: ${name} v${version} - ${(result && result.error) || 'unknown error'}`);
                }
            }).catch((err) => {
                console.error(`[${EXT_NAME}] updateJob error: ${err.message}`);
                job.status = 'done';
                job.result = { success: false, name, error: err.message };
            });

            return { jobId: id, name, version };
        },

        getInstalled() {
            try {
                return extManager.getInstalled();
            } catch (err) {
                console.error(`[${EXT_NAME}] getInstalled error:`, err.message);
                return [];
            }
        },

        scanLocalExtensions() {
            try {
                return extManager.scanLocalExtensions();
            } catch (err) {
                console.error(`[${EXT_NAME}] scanLocalExtensions error:`, err.message);
                return [];
            }
        },

        async checkUpdates() {
            try {
                return await extManager.checkUpdates();
            } catch (err) {
                console.error(`[${EXT_NAME}] checkUpdates error:`, err.message);
                return [];
            }
        },

        getConfig() {
            try {
                return configManager.load();
            } catch (err) {
                console.error(`[${EXT_NAME}] getConfig error:`, err.message);
                return configManager.getDefaultConfig();
            }
        },

        saveRegistry(registry) {
            try {
                configManager.setRegistry(registry);
                return { success: true };
            } catch (err) {
                console.error(`[${EXT_NAME}] saveRegistry error:`, err.message);
                return { success: false, error: err.message };
            }
        },

        saveAuth(auth) {
            try {
                configManager.setAuth(auth);
                return { success: true };
            } catch (err) {
                console.error(`[${EXT_NAME}] saveAuth error:`, err.message);
                return { success: false, error: err.message };
            }
        },

        adoptPackage(name, version) {
            try {
                const config = configManager.load();
                configManager.addPackage(name, version, configManager.getPrimaryRegistryUrl(config));
                return { success: true, name, version };
            } catch (err) {
                console.error(`[${EXT_NAME}] adoptPackage error:`, err.message);
                return { success: false, name, error: err.message };
            }
        },

        saveRegistries(registries) {
            try {
                configManager.setRegistries(registries);
                return { success: true };
            } catch (err) {
                console.error(`[${EXT_NAME}] saveRegistries error:`, err.message);
                return { success: false, error: err.message };
            }
        },

        async restorePackages() {
            try {
                const result = await extManager.restore();
                console.info(`[${EXT_NAME}] Restore complete: ${result.success} succeeded, ${result.failed} failed`);
                return result;
            } catch (err) {
                console.error(`[${EXT_NAME}] restorePackages error: ${err.message}`);
                return { success: 0, failed: 0, error: err.message };
            }
        },
    },
};
