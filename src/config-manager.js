'use strict';

const fs = require('fs');
const path = require('path');

const CONFIG_FILENAME = 'cocos-npm-config.json';
const DEFAULT_REGISTRY = 'http://localhost:8081/repository/npm-cocos/';

function getConfigPath() {
    return path.join(Editor.Project.path, CONFIG_FILENAME);
}

function getDefaultConfig() {
    return {
        registries: [
            { name: 'Default', url: DEFAULT_REGISTRY, auth: '' },
        ],
        scope: '',
        packages: {},
    };
}

/**
 * Migrate old single-registry format to new multi-registry format.
 * Old format: { registry: "...", auth: "...", ... }
 * New format: { registries: [{ name, url, auth }], ... }
 */
function migrateConfig(config) {
    if (config.registries && Array.isArray(config.registries)) {
        return config; // already migrated
    }
    const registries = [];
    if (config.registry) {
        registries.push({
            name: 'Default',
            url: config.registry,
            auth: config.auth || '',
        });
    }
    config.registries = registries.length > 0 ? registries : getDefaultConfig().registries;
    // Keep old fields for backward compat but registries is the source of truth
    delete config.registry;
    delete config.auth;
    return config;
}

function load() {
    const configPath = getConfigPath();
    try {
        if (!fs.existsSync(configPath)) {
            return getDefaultConfig();
        }
        const raw = fs.readFileSync(configPath, 'utf-8');
        const config = JSON.parse(raw);
        const base = getDefaultConfig();
        const merged = Object.assign(base, config);
        return migrateConfig(merged);
    } catch (err) {
        console.warn(`[cocos-npm-manager] Failed to load config: ${err.message}`);
        return getDefaultConfig();
    }
}

function save(config) {
    const configPath = getConfigPath();
    fs.writeFileSync(configPath, JSON.stringify(config, null, 4), 'utf-8');
}

function addPackage(name, version, registry) {
    const config = load();
    if (!config.packages) {
        config.packages = {};
    }
    config.packages[name] = {
        version: version,
        registry: registry || getPrimaryRegistryUrl(config),
        installedAt: new Date().toISOString(),
    };
    save(config);
}

function removePackage(name) {
    const config = load();
    if (config.packages && config.packages[name]) {
        delete config.packages[name];
        save(config);
    }
}

/**
 * Get the primary (first) registry URL from config.
 */
function getPrimaryRegistryUrl(config) {
    if (config.registries && config.registries.length > 0) {
        return config.registries[0].url;
    }
    return DEFAULT_REGISTRY;
}

/**
 * Get auth for a specific registry URL.
 */
function getAuthForRegistry(config, registryUrl) {
    if (!config.registries) return '';
    const entry = config.registries.find(r => r.url === registryUrl);
    return entry ? (entry.auth || '') : '';
}

/**
 * Replace the entire registries array.
 */
function setRegistries(registries) {
    const config = load();
    config.registries = registries;
    save(config);
}

/**
 * Add a new registry entry.
 */
function addRegistry(name, url, auth) {
    const config = load();
    if (!config.registries) config.registries = [];
    config.registries.push({ name: name || '', url: url, auth: auth || '' });
    save(config);
}

/**
 * Remove a registry by index.
 */
function removeRegistry(index) {
    const config = load();
    if (config.registries && index >= 0 && index < config.registries.length) {
        config.registries.splice(index, 1);
        save(config);
    }
}

/**
 * Update a registry entry at the given index.
 */
function updateRegistry(index, name, url, auth) {
    const config = load();
    if (config.registries && index >= 0 && index < config.registries.length) {
        config.registries[index] = { name: name || '', url: url, auth: auth || '' };
        save(config);
    }
}

// Legacy compat: setRegistry updates the first registry's URL
function setRegistry(registry) {
    const config = load();
    if (config.registries && config.registries.length > 0) {
        config.registries[0].url = registry;
    } else {
        config.registries = [{ name: 'Default', url: registry, auth: '' }];
    }
    save(config);
}

// Legacy compat: setAuth updates the first registry's auth
function setAuth(auth) {
    const config = load();
    if (config.registries && config.registries.length > 0) {
        config.registries[0].auth = auth;
    }
    save(config);
}

function setScope(scope) {
    const config = load();
    config.scope = scope;
    save(config);
}

function getPackages() {
    const config = load();
    return config.packages || {};
}

module.exports = {
    load,
    save,
    addPackage,
    removePackage,
    setRegistry,
    setAuth,
    setScope,
    getPackages,
    getDefaultConfig,
    getConfigPath,
    getPrimaryRegistryUrl,
    getAuthForRegistry,
    setRegistries,
    addRegistry,
    removeRegistry,
    updateRegistry,
};
