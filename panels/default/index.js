'use strict';

const { ipcRenderer } = require('electron');
const { t, setLanguage, getLanguage } = require('./i18n');

function ipc(method, ...args) {
    return ipcRenderer.invoke('cnm:' + method, ...args);
}

// ===== Module-level state & panel reference =====
let panel = null;
let _state = null;
let _searchDebounceTimer = null;

function getInitialState() {
    return {
        currentTab: 'browse',
        searchQuery: '',
        browseResults: [],
        installedList: [],
        updatesList: [],
        installedMap: {},
        packageVersions: {},
        packageDetails: {},
        isLoading: false,
    };
}

// ===== Utility Functions =====
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function safeAttr(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function compareSemverLocal(a, b) {
    const parseVer = (v) => {
        const [main, pre] = String(v).split('-', 2);
        const parts = main.replace(/^v/i, '').split('.').map(Number);
        return { major: parts[0] || 0, minor: parts[1] || 0, patch: parts[2] || 0, pre: pre || '' };
    };
    const va = parseVer(a);
    const vb = parseVer(b);
    if (va.major !== vb.major) return va.major - vb.major;
    if (va.minor !== vb.minor) return va.minor - vb.minor;
    if (va.patch !== vb.patch) return va.patch - vb.patch;
    if (va.pre && !vb.pre) return -1;
    if (!va.pre && vb.pre) return 1;
    if (va.pre && vb.pre) return va.pre < vb.pre ? -1 : (va.pre > vb.pre ? 1 : 0);
    return 0;
}

function fuzzyMatch(str, query) {
    if (!query) return true;
    const s = String(str).toLowerCase();
    const q = query.toLowerCase();
    let si = 0, qi = 0;
    while (si < s.length && qi < q.length) {
        if (s[si] === q[qi]) qi++;
        si++;
    }
    return qi === q.length;
}

// ===== Log Store =====
const _logs = [];

function pushLog(text, isError) {
    const now = new Date();
    const time = now.getHours().toString().padStart(2,'0') + ':'
               + now.getMinutes().toString().padStart(2,'0') + ':'
               + now.getSeconds().toString().padStart(2,'0');
    _logs.push({ time, text, isError });
    if (_logs.length > 500) _logs.shift();
    // If log modal is open, append directly
    if (panel && panel.$.logBody) {
        const overlay = panel.$.logModal;
        if (overlay && !overlay.classList.contains('hidden')) {
            appendLogEntry(panel.$.logBody, { time, text, isError });
        }
    }
}

function appendLogEntry(container, entry) {
    const div = document.createElement('div');
    div.className = 'log-entry' + (entry.isError ? ' error' : '');
    div.innerHTML = '<span class="log-time">' + entry.time + '</span>'
                  + '<span class="log-msg">' + escapeHtml(entry.text) + '</span>';
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

function renderLogBody(container) {
    container.innerHTML = '';
    if (_logs.length === 0) {
        container.innerHTML = '<div class="log-empty">' + escapeHtml(t('log.empty')) + '</div>';
        return;
    }
    _logs.forEach(function(e) { appendLogEntry(container, e); });
    container.scrollTop = container.scrollHeight;
}

function setStatus(text, isError) {
    if (panel && panel.$.statusText) {
        panel.$.statusText.textContent = text;
        panel.$.statusText.classList.toggle('error', !!isError);
    }
    pushLog(text, isError);
    if (isError) {
        console.error('[NPM Manager] error: ' + text);
    } else {
        console.log('[NPM Manager] ' + text);
    }
}

// ===== Tab Management =====
function switchTab(tabName) {
    _state.currentTab = tabName;

    const tabs = panel.$.tabsContainer.querySelectorAll('.tab');
    tabs.forEach((t) => t.classList.toggle('active', t.dataset.tab === tabName));

    if (tabName === 'browse') {
        if (_state.browseResults.length === 0) {
            loadBrowseData();
        } else {
            renderCurrentTab();
        }
    } else if (tabName === 'installed') {
        loadInstalledData();
    } else if (tabName === 'updates') {
        loadUpdatesData();
    }
}

function renderCurrentTab() {
    const tab = _state.currentTab;
    if (tab === 'browse') renderBrowse();
    else if (tab === 'installed') renderInstalled();
    else if (tab === 'updates') renderUpdates();
}

// ===== Config =====
async function loadConfig() {
    try {
        const config = await ipc('get-config');
        if (config) {
            renderRegistryList(config.registries || []);
        }
    } catch (e) {
        console.error('Failed to load config:', e);
    }
}

function renderRegistryList(registries) {
    const container = document.getElementById('registryList');
    if (!container) return;
    container.innerHTML = '';

    if (!registries || registries.length === 0) {
        container.innerHTML = '<div style="color:rgba(255,255,255,0.3);font-size:12px;text-align:center;padding:12px;">' + escapeHtml(t('config.noRegistry')) + '</div>';
        return;
    }

    registries.forEach(function(reg, index) {
        const item = document.createElement('div');
        item.className = 'registry-item';
        item.dataset.index = index;

        item.innerHTML = '<div class="registry-item-header">'
            + '<span class="registry-item-index">' + (index + 1) + '</span>'
            + '<div class="registry-item-fields">'
            + '<div class="registry-field-row">'
            + '<label>' + escapeHtml(t('config.registryNameLabel')) + '</label>'
            + '<input type="text" class="reg-name" value="' + safeAttr(reg.name || '') + '" placeholder="' + safeAttr(t('config.registryNamePlaceholder')) + '">'
            + '</div>'
            + '<div class="registry-field-row">'
            + '<label>URL</label>'
            + '<input type="text" class="reg-url" value="' + safeAttr(reg.url || '') + '" placeholder="' + safeAttr(t('config.registryUrlPlaceholder')) + '">'
            + '</div>'
            + '<div class="registry-field-row">'
            + '<label>Auth</label>'
            + '<input type="text" class="reg-auth" value="' + safeAttr(reg.auth || '') + '" placeholder="' + safeAttr(t('config.registryAuthPlaceholder')) + '">'
            + '</div>'
            + '</div>'
            + '<button class="btn-remove-registry" data-index="' + index + '" title="' + safeAttr(t('config.removeRegistry')) + '">&times;</button>'
            + '</div>';

        container.appendChild(item);
    });

    // Bind remove buttons
    container.querySelectorAll('.btn-remove-registry').forEach(function(btn) {
        btn.addEventListener('click', function() {
            const idx = parseInt(btn.dataset.index, 10);
            const items = collectRegistriesFromUI();
            items.splice(idx, 1);
            renderRegistryList(items);
        });
    });
}

function collectRegistriesFromUI() {
    const container = document.getElementById('registryList');
    if (!container) return [];
    const items = container.querySelectorAll('.registry-item');
    const registries = [];
    items.forEach(function(item) {
        const name = item.querySelector('.reg-name').value.trim();
        const url = item.querySelector('.reg-url').value.trim();
        const auth = item.querySelector('.reg-auth').value.trim();
        if (url) {
            registries.push({ name: name, url: url, auth: auth });
        }
    });
    return registries;
}

async function saveConfig() {
    const registries = collectRegistriesFromUI();

    if (registries.length === 0) {
        setStatus(t('config.atLeastOneRegistry'), true);
        return;
    }

    try {
        await ipc('save-registries', registries);
        setStatus(t('config.status.configSavedCount', { count: registries.length }));
        loadBrowseData();
    } catch (e) {
        setStatus(t('config.status.saveFailed'), true);
    }
}

async function restoreAll() {
    if (!confirm(t('config.restoreConfirm'))) return;

    setStatus(t('config.status.restoringExt'));
    _state.isLoading = true;
    renderCurrentTab();

    try {
        const res = await ipc('restore-packages');
        setStatus(t('config.status.restoreComplete', { success: res.success, failed: res.failed }));
    } catch (e) {
        setStatus(t('config.status.restoreFailed'), true);
    }

    _state.isLoading = false;
    await loadInstalledMap();
    renderCurrentTab();
}

// ===== Installed Map (quick lookup) =====
async function loadInstalledMap() {
    try {
        const list = await ipc('get-installed');
        const map = {};
        if (Array.isArray(list)) {
            for (const pkg of list) {
                map[pkg.name] = {
                    version: pkg.version,
                    author: pkg.author,
                    source: pkg.source,
                };
            }
        }
        _state.installedMap = map;
    } catch (e) {
        console.error('Failed to load installed map:', e);
    }
}

// ===== Browse Tab =====
async function _doServerSearch(query) {
    _state.isLoading = true;
    renderBrowse();
    setStatus(t('config.status.searching'));

    try {
        const results = await ipc('search-packages', query);
        console.log('Search results for : ', JSON.stringify(results, null, 2));
        _state.browseResults = results || [];
        await loadInstalledMap();
        setStatus(t('config.status.searchFound', { count: _state.browseResults.length }));
    } catch (e) {
        _state.browseResults = [];
        setStatus(t('config.status.searchFailed'), true);
    }

    _state.isLoading = false;
    renderBrowse();
}

async function doSearch() {
    const query = panel.$.searchBox.value.trim();
    _state.searchQuery = query;

    if (_state.currentTab !== 'browse') {
        switchTab('browse');
    }

    if (!query) {
        loadBrowseData();
        return;
    }
    await _doServerSearch(query);
}

function doRefresh() {
    if (_state.currentTab === 'browse') {
        loadBrowseData();
    } else if (_state.currentTab === 'installed') {
        loadInstalledData();
    } else if (_state.currentTab === 'updates') {
        loadUpdatesData();
    }
}

async function loadBrowseData() {
    _state.isLoading = true;
    renderBrowse();
    setStatus(t('config.status.loading'));

    try {
        const packages = await ipc('list-all-packages');
        console.log('All packages: ', JSON.stringify(packages, null, 2));
        _state.browseResults = packages || [];
        await loadInstalledMap();
        setStatus(t('config.status.packagesCount', { count: _state.browseResults.length }));
    } catch (e) {
        _state.browseResults = [];
        setStatus(t('config.status.loadFailed'), true);
    }

    _state.isLoading = false;
    renderBrowse();
}

function renderBrowse() {
    const container = panel.$.content;

    if (_state.isLoading) {
        container.innerHTML = '<div class="spinner-container"><div class="spinner"></div></div>';
        return;
    }

    let packages = _state.browseResults;

    const q = _state.searchQuery.trim();
    if (q) {
        packages = packages.filter(function(p) {
            return fuzzyMatch(p.name || '', q)
                || fuzzyMatch(p.description || '', q)
                || fuzzyMatch(p.author || '', q);
        });
    }

    if (packages.length === 0) {
        container.innerHTML = '<div class="empty-message">' + escapeHtml(t('browse.noResults')) + '</div>';
        return;
    }

    container.innerHTML = packages.map(function(pkg) { return renderBrowseCard(pkg); }).join('');
    bindBrowseCardEvents(container);
    eagerLoadCardDetails(container, packages.map(function(p) { return p.name; }));
}

function renderBrowseCard(pkg) {
    const installed = _state.installedMap[pkg.name];
    const pkgId = safeAttr(pkg.name);

    let releaseNotesHtml = '';
    if (pkg.releaseNote) {
        releaseNotesHtml = '<div class="pkg-release-notes">' + escapeHtml(pkg.releaseNote) + '</div>';
    }

    let authorHtml = '';
    if (pkg.author) {
        authorHtml = '<div class="pkg-author">' + escapeHtml(t('browse.developer')) + ': ' + escapeHtml(pkg.author) + '</div>';
    }

    let registryTag = '';
    if (pkg._registryName) {
        registryTag = '<span class="tag-managed" style="font-size:10px;padding:2px 8px;">' + escapeHtml(pkg._registryName) + '</span>';
    }

    const btnHtml = getInstallButtonHtml(pkg.name, pkg.version, installed);

    return '<div class="pkg-card" data-pkg="' + pkgId + '">'
        + '<div class="pkg-header">'
        + '<span class="pkg-name">' + escapeHtml(pkg.name) + '</span>'
        + '<span class="pkg-version-badge">v' + escapeHtml(pkg.version) + '</span>'
        + registryTag
        + '<button class="btn-changelog" data-action="changelog" data-pkg="' + pkgId + '">' + escapeHtml(t('browse.changelog')) + '</button>'
        + '</div>'
        + '<div class="pkg-desc">' + escapeHtml(pkg.description || t('browse.noDescription')) + '</div>'
        + releaseNotesHtml
        + '<div class="pkg-card-notes"></div>'
        + authorHtml
        + '<div class="pkg-footer">'
        + '<select data-action="version-select" data-pkg="' + pkgId + '">'
        + '<option value="' + safeAttr(pkg.version) + '">' + escapeHtml(pkg.version) + '</option>'
        + '</select>'
        + btnHtml
        + '</div>'
        + '</div>';
}

function getInstallButtonHtml(pkgName, selectedVersion, installed) {
    const pkgId = safeAttr(pkgName);
    const ver = escapeHtml(selectedVersion);

    if (!installed) {
        return '<button class="btn btn-primary" data-action="install" data-pkg="' + pkgId + '" data-version="' + safeAttr(selectedVersion) + '">' + escapeHtml(t('browse.install')) + ' v' + ver + '</button>';
    }

    const cmp = compareSemverLocal(selectedVersion, installed.version);
    if (cmp === 0) {
        return '<button class="btn btn-disabled">' + escapeHtml(t('browse.installed')) + '</button>';
    } else if (cmp > 0) {
        return '<button class="btn btn-primary" data-action="install" data-pkg="' + pkgId + '" data-version="' + safeAttr(selectedVersion) + '">' + escapeHtml(t('browse.updateTo')) + ' v' + ver + '</button>';
    } else {
        return '<button class="btn btn-warning" data-action="install" data-pkg="' + pkgId + '" data-version="' + safeAttr(selectedVersion) + '">' + escapeHtml(t('browse.rollbackTo')) + ' v' + ver + '</button>';
    }
}

function bindBrowseCardEvents(container) {
    container.querySelectorAll('[data-action="changelog"]').forEach(function(btn) {
        btn.addEventListener('click', function() { showChangelog(btn.dataset.pkg); });
    });

    container.querySelectorAll('[data-action="install"]').forEach(function(btn) {
        btn.addEventListener('click', function() { doInstall(btn.dataset.pkg, btn.dataset.version); });
    });

    container.querySelectorAll('[data-action="version-select"]').forEach(function(sel) {
        let loaded = false;
        sel.addEventListener('focus', async function() {
            if (loaded) return;
            loaded = true;
            await loadVersionsForSelect(sel.dataset.pkg, sel);
        });
        sel.addEventListener('change', function() {
            const pkgName = sel.dataset.pkg;
            const selectedVersion = sel.value;
            const card = sel.closest('.pkg-card');
            if (!card) return;

            // Show release notes for the selected version
            const pkgInfo = _state.packageDetails[pkgName];
            const notesDiv = card.querySelector('.pkg-card-notes');
            if (notesDiv && pkgInfo && pkgInfo.allVersions) {
                const vData = pkgInfo.allVersions[selectedVersion] || {};
                const notes = vData.releaseNote || vData.changelog || vData.changes || vData.release_notes || '';
                notesDiv.innerHTML = notes
                    ? '<div class="pkg-release-notes">' + escapeHtml(notes) + '</div>'
                    : '';
            }

            const installed = _state.installedMap[pkgName];
            const footer = card.querySelector('.pkg-footer');
            const oldBtn = footer.querySelector('[data-action="install"], .btn-disabled');
            if (oldBtn) {
                const tmp = document.createElement('div');
                tmp.innerHTML = getInstallButtonHtml(pkgName, selectedVersion, installed);
                const newBtn = tmp.firstElementChild;
                oldBtn.replaceWith(newBtn);
                if (newBtn.dataset && newBtn.dataset.action === 'install') {
                    newBtn.addEventListener('click', function() { doInstall(newBtn.dataset.pkg, newBtn.dataset.version); });
                }
            }
        });
    });
}

async function loadVersionsForSelect(pkgName, selectEl) {
    if (_state.packageDetails[pkgName]) {
        const info = _state.packageDetails[pkgName];
        populateVersionSelect(selectEl, info.versions, selectEl.value);
        return;
    }

    try {
        const info = await ipc('get-package-info', pkgName);
        if (info) {
            _state.packageDetails[pkgName] = info;
            populateVersionSelect(selectEl, info.versions, selectEl.value);
        }
    } catch (e) {
        console.error('Failed to load versions for', pkgName, e);
    }
}

function populateVersionSelect(selectEl, versions, currentVal) {
    const maxVersions = 30;
    const list = (versions || []).slice(0, maxVersions);
    selectEl.innerHTML = '';
    for (const ver of list) {
        const opt = document.createElement('option');
        opt.value = ver;
        opt.textContent = ver;
        if (ver === currentVal) opt.selected = true;
        selectEl.appendChild(opt);
    }
}

// Apply full package details (releaseNote, author, version list) to an already-rendered card
function applyPackageDetails(card, info) {
    const latestData = (info.allVersions && info.allVersions[info.latest]) || {};
    const notes = latestData.releaseNote || latestData.releaseNotes || latestData.changelog || latestData.changes || '';
    const notesDiv = card.querySelector('.pkg-card-notes');
    if (notesDiv) {
        notesDiv.innerHTML = notes ? '<div class="pkg-release-notes">' + escapeHtml(notes) + '</div>' : '';
    }
    if (info.author) {
        let authorEl = card.querySelector('.pkg-author');
        if (!authorEl) {
            authorEl = document.createElement('div');
            authorEl.className = 'pkg-author';
            const footer = card.querySelector('.pkg-footer');
            if (footer) card.insertBefore(authorEl, footer);
        }
        authorEl.textContent = t('browse.developer') + ': ' + info.author;
    }
    // Populate version select if it still has only the placeholder option
    const sel = card.querySelector('[data-action="version-select"], [data-action="update-version-select"]');
    if (sel && sel.options.length <= 1 && info.versions && info.versions.length > 0) {
        populateVersionSelect(sel, info.versions, sel.value);
    }
}

// Immediately show cached details and kick off background fetches for cards not yet loaded
function eagerLoadCardDetails(container, pkgNames) {
    pkgNames.forEach(function(name) {
        const card = container.querySelector('[data-pkg="' + safeAttr(name) + '"]');
        if (!card) return;
        if (_state.packageDetails[name]) {
            applyPackageDetails(card, _state.packageDetails[name]);
            return;
        }
        ipc('get-package-info', name).then(function(info) {
            if (!info) return;
            _state.packageDetails[name] = info;
            if (card.isConnected) applyPackageDetails(card, info);
        }).catch(function() {});
    });
}

// ===== Install Action =====
async function doInstall(name, version) {
    setStatus(t('config.status.installing', { name: name, version: version }));

    try {
        // Use the job-based API to avoid IPC timeout on slow downloads/extractions
        const job = await ipc('start-install-job', name, version);
        if (!job || !job.jobId) {
            setStatus(t('config.status.installJobFailed', { name: name }), true);
            return;
        }

        // Poll until the job finishes
        const result = await new Promise((resolve, reject) => {
            const INTERVAL = 1000;
            const MAX_WAIT = 300000; // 5 minutes max
            let elapsed = 0;

            const timer = setInterval(async () => {
                elapsed += INTERVAL;
                try {
                    const status = await ipc('get-install-job', job.jobId);
                    if (status && status.status === 'done') {
                        clearInterval(timer);
                        resolve(status.result);
                    } else if (elapsed >= MAX_WAIT) {
                        clearInterval(timer);
                        reject(new Error(t('config.status.installTimeout')));
                    }
                    // status === 'running' or 'pending': keep waiting
                } catch (e) {
                    clearInterval(timer);
                    reject(e);
                }
            }, INTERVAL);
        });

        if (result && result.success) {
            setStatus(t('config.status.installSuccess', { name: name, version: version }));
            // Clear detail cache so next eagerLoad will re-fetch
            delete _state.packageDetails[name];
            await loadInstalledMap();
            // Reload browse list to refresh button states
            if (_state.currentTab === 'browse') {
                loadBrowseData();
            } else {
                renderCurrentTab();
            }
        } else {
            setStatus(t('config.status.installFailed', { name: name }) + ' - ' + ((result && result.error) || t('config.status.unknownError')), true);
        }
    } catch (e) {
        setStatus(t('config.status.installFailed', { name: name }) + ' - ' + (e && e.message ? e.message : String(e)), true);
        console.error('[NPM Manager] doInstall exception:', e);
    }
}

// ===== Installed Tab =====
async function loadInstalledData() {
    _state.isLoading = true;
    renderInstalled();

    try {
        const list = await ipc('get-installed');
        _state.installedList = list || [];
    } catch (e) {
        _state.installedList = [];
        setStatus(t('config.status.loadInstalledFailed'), true);
    }

    _state.isLoading = false;
    renderInstalled();
}

function renderInstalled() {
    const container = panel.$.content;

    if (_state.isLoading) {
        container.innerHTML = '<div class="spinner-container"><div class="spinner"></div></div>';
        return;
    }

    let packages = _state.installedList;

    const q = _state.searchQuery.trim();
    if (q) {
        packages = packages.filter(function(p) {
            return fuzzyMatch(p.name || '', q)
                || fuzzyMatch(p.description || '', q)
                || fuzzyMatch(p.author || '', q);
        });
    }

    if (packages.length === 0) {
        container.innerHTML = '<div class="empty-message">' + escapeHtml(t('installed.noInstalled')) + '</div>';
        return;
    }

    container.innerHTML = packages.map(function(pkg) { return renderInstalledCard(pkg); }).join('');
    bindInstalledCardEvents(container);
}

function renderInstalledCard(pkg) {
    const pkgId = safeAttr(pkg.name);

    let tagHtml = '';
    if (pkg.source === 'managed') {
        tagHtml = '<span class="tag-managed">' + escapeHtml(t('installed.managed')) + '</span>';
        if (!pkg.exists) {
            tagHtml += ' <span class="tag-missing">' + escapeHtml(t('installed.missing')) + '</span>';
        }
    } else {
        tagHtml = '<span class="tag-local">' + escapeHtml(t('installed.localOnly')) + '</span>';
    }

    let dateHtml = '';
    if (pkg.installedAt) {
        const d = new Date(pkg.installedAt);
        dateHtml = '<span class="installed-at">' + escapeHtml(t('installed.installedAt')) + ' ' + d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + '</span>';
    }

    let authorHtml = '';
    if (pkg.author) {
        authorHtml = '<div class="pkg-author">' + escapeHtml(t('browse.developer')) + ': ' + escapeHtml(pkg.author) + '</div>';
    }

    return '<div class="pkg-card" data-pkg="' + pkgId + '">'
        + '<div class="pkg-header">'
        + '<span class="pkg-name">' + escapeHtml(pkg.name) + '</span>'
        + '<span class="pkg-version-badge">v' + escapeHtml(pkg.version) + '</span>'
        + tagHtml
        + dateHtml
        + '<button class="btn-changelog" data-action="changelog" data-pkg="' + pkgId + '">' + escapeHtml(t('browse.changelog')) + '</button>'
        + '</div>'
        + '<div class="pkg-desc">' + escapeHtml(pkg.description || t('browse.noDescription')) + '</div>'
        + authorHtml
        + '<div class="pkg-footer">'
        + '<button class="btn btn-danger" data-action="uninstall" data-pkg="' + pkgId + '">' + escapeHtml(t('installed.uninstall')) + '</button>'
        + '</div>'
        + '</div>';
}

function bindInstalledCardEvents(container) {
    container.querySelectorAll('[data-action="changelog"]').forEach(function(btn) {
        btn.addEventListener('click', function() { showChangelog(btn.dataset.pkg); });
    });

    container.querySelectorAll('[data-action="uninstall"]').forEach(function(btn) {
        btn.addEventListener('click', function() { doUninstall(btn.dataset.pkg); });
    });
}

async function doUninstall(name) {
    if (!confirm(t('installed.uninstallConfirm', { name: name }))) return;

    setStatus(t('config.status.uninstalling', { name: name }));

    try {
        const res = await ipc('uninstall-package', name);
        if (res && res.success) {
            setStatus(t('config.status.uninstallSuccess', { name: name }));
            await loadInstalledMap();
            loadInstalledData();
        } else {
            const errMsg = (res && res.error) ? ' - ' + res.error : '';
            console.warn('[NPM Manager] uninstall-package returned failure:', res);
            setStatus(t('config.status.uninstallFailed', { name: name }) + errMsg, true);
        }
    } catch (e) {
        console.error('[NPM Manager] doUninstall error:', e);
        setStatus(t('config.status.uninstallFailed', { name: name }) + (e && e.message ? ' - ' + e.message : ''), true);
    }
}

// ===== Updates Tab =====
async function loadUpdatesData() {
    _state.isLoading = true;
    renderUpdates();
    setStatus(t('config.status.checking'));

    try {
        const updates = await ipc('check-updates');
        _state.updatesList = updates || [];
        if (_state.updatesList.length === 0) {
            setStatus(t('updates.noUpdates'));
        } else {
            setStatus(t('config.status.updatesAvailable', { count: _state.updatesList.length }));
        }
    } catch (e) {
        _state.updatesList = [];
        setStatus(t('config.status.checkUpdatesFailed'), true);
    }

    _state.isLoading = false;
    renderUpdates();
}

function renderUpdates() {
    const container = panel.$.content;

    if (_state.isLoading) {
        container.innerHTML = '<div class="spinner-container"><div class="spinner"></div></div>';
        return;
    }

    const packages = _state.updatesList;

    if (packages.length === 0) {
        container.innerHTML = '<div class="empty-message">' + escapeHtml(t('updates.noUpdates')) + '</div>';
        return;
    }

    container.innerHTML = packages.map(function(pkg) { return renderUpdateCard(pkg); }).join('');
    bindUpdateCardEvents(container);
    eagerLoadCardDetails(container, packages.map(function(p) { return p.name; }));
}

function renderUpdateCard(pkg) {
    const pkgId = safeAttr(pkg.name);

    return '<div class="pkg-card" data-pkg="' + pkgId + '">'
        + '<div class="pkg-header">'
        + '<span class="pkg-name">' + escapeHtml(pkg.name) + '</span>'
        + '<span class="pkg-version-badge">v' + escapeHtml(pkg.localVersion) + ' → v' + escapeHtml(pkg.latestVersion) + '</span>'
        + '<button class="btn-changelog" data-action="changelog" data-pkg="' + pkgId + '">' + escapeHtml(t('browse.changelog')) + '</button>'
        + '</div>'
        + '<div class="pkg-desc">' + escapeHtml(pkg.description || t('browse.noDescription')) + '</div>'
        + '<div class="pkg-card-notes"></div>'
        + '<div class="pkg-footer">'
        + '<select data-action="update-version-select" data-pkg="' + pkgId + '">'
        + '<option value="' + safeAttr(pkg.latestVersion) + '">' + escapeHtml(pkg.latestVersion) + '</option>'
        + '</select>'
        + '<button class="btn btn-primary" data-action="update" data-pkg="' + pkgId + '" data-version="' + safeAttr(pkg.latestVersion) + '">' + escapeHtml(t('browse.updateTo')) + ' v' + escapeHtml(pkg.latestVersion) + '</button>'
        + '</div>'
        + '</div>';
}

function bindUpdateCardEvents(container) {
    container.querySelectorAll('[data-action="changelog"]').forEach(function(btn) {
        btn.addEventListener('click', function() { showChangelog(btn.dataset.pkg); });
    });

    container.querySelectorAll('[data-action="update"]').forEach(function(btn) {
        btn.addEventListener('click', function() { doUpdate(btn.dataset.pkg, btn.dataset.version); });
    });

    container.querySelectorAll('[data-action="update-version-select"]').forEach(function(sel) {
        let loaded = false;
        sel.addEventListener('focus', async function() {
            if (loaded) return;
            loaded = true;
            await loadVersionsForSelect(sel.dataset.pkg, sel);
        });
        sel.addEventListener('change', function() {
            const pkgName = sel.dataset.pkg;
            const selectedVersion = sel.value;
            const card = sel.closest('.pkg-card');
            if (!card) return;
            const installed = _state.installedMap[pkgName];
            const updateBtn = card.querySelector('[data-action="update"]');
            if (!updateBtn) return;

            updateBtn.dataset.version = selectedVersion;
            const cmp = installed ? compareSemverLocal(selectedVersion, installed.version) : 1;
            if (cmp === 0) {
                updateBtn.textContent = t('updates.currentVersion');
                updateBtn.className = 'btn btn-disabled';
            } else if (cmp > 0) {
                updateBtn.textContent = t('browse.updateTo') + ' v' + selectedVersion;
                updateBtn.className = 'btn btn-primary';
            } else {
                updateBtn.textContent = t('browse.rollbackTo') + ' v' + selectedVersion;
                updateBtn.className = 'btn btn-warning';
            }
        });
    });
}

async function doUpdate(name, version) {
    setStatus(t('config.status.updating', { name: name, version: version }));

    try {
        const job = await ipc('start-update-job', name, version);
        if (!job || !job.jobId) {
            setStatus(t('config.status.updateJobFailed', { name: name }), true);
            return;
        }

        const result = await new Promise((resolve, reject) => {
            const INTERVAL = 1000;
            const MAX_WAIT = 300000;
            let elapsed = 0;

            const timer = setInterval(async () => {
                elapsed += INTERVAL;
                try {
                    const status = await ipc('get-install-job', job.jobId);
                    if (status && status.status === 'done') {
                        clearInterval(timer);
                        resolve(status.result);
                    } else if (elapsed >= MAX_WAIT) {
                        clearInterval(timer);
                        reject(new Error(t('config.status.updateTimeout')));
                    }
                } catch (e) {
                    clearInterval(timer);
                    reject(e);
                }
            }, INTERVAL);
        });

        if (result && result.success) {
            setStatus(t('config.status.updateSuccess', { name: name, version: version }));
            // Clear cache so next eagerLoad reads latest releaseNote
            delete _state.packageDetails[name];
            await loadInstalledMap();
            await loadUpdatesData();
        } else {
            setStatus(t('config.status.updateFailed', { name: name }) + ' - ' + ((result && result.error) || t('config.status.unknownError')), true);
        }
    } catch (e) {
        setStatus(t('config.status.updateFailed', { name: name }) + ' - ' + (e && e.message ? e.message : String(e)), true);
        console.error('[NPM Manager] doUpdate exception:', e);
    }
}

// ===== Changelog Modal =====
async function showChangelog(name) {
    panel.$.changelogTitle.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>' + escapeHtml(t('changelog.title', { name: name }));
    panel.$.changelogBody.innerHTML = '<div class="spinner-container"><div class="spinner"></div></div>';
    panel.$.changelogModal.classList.remove('hidden');

    try {
        const data = await ipc('get-changelog', name);
        if (!data || !data.changelog || data.changelog.length === 0) {
            panel.$.changelogBody.innerHTML = '<div class="empty-message">' + escapeHtml(t('changelog.noChangelog')) + '</div>';
            return;
        }

        const installed = _state.installedMap[name];
        const localVer = installed ? installed.version : '';

        panel.$.changelogBody.innerHTML = data.changelog.map(function(entry) {
            const isCurrentVer = localVer && entry.version === localVer;
            const currentTag = isCurrentVer ? '<span class="changelog-current">' + escapeHtml(t('changelog.currentVersion')) + '</span>' : '';

            let dateStr = '';
            if (entry.date) {
                const d = new Date(entry.date);
                if (!isNaN(d.getTime())) {
                    dateStr = d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
                }
            }

            let notesHtml;
            if (entry.notes) {
                notesHtml = '<div class="changelog-notes">' + escapeHtml(entry.notes) + '</div>';
            } else {
                notesHtml = '<div class="changelog-no-notes">' + escapeHtml(t('changelog.noNotes')) + '</div>';
            }

            return '<div class="changelog-entry">'
                + '<span class="changelog-ver">v' + escapeHtml(entry.version) + '</span>'
                + (dateStr ? '<span class="changelog-date">' + dateStr + '</span>' : '')
                + currentTag
                + notesHtml
                + '</div>';
        }).join('');
    } catch (e) {
        panel.$.changelogBody.innerHTML = '<div class="empty-message">' + escapeHtml(t('changelog.loadFailed')) + '</div>';
    }
}

function closeChangelog() {
    panel.$.changelogModal.classList.add('hidden');
}

// ===== Panel Definition =====
const TEMPLATE = `
<style>
    /* ===== Reset & Base ===== */
    body {
        display: flex;
        flex-direction: column;
        background: #1a1a20;
        color: #e6e6e6;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        font-size: 14px;
        height: 100%;
        overflow: hidden;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
    }

    /* ===== Scrollbar ===== */
    ::-webkit-scrollbar { width: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.15); border-radius: 3px; }
    ::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.25); }

    /* ===== Toolbar / Header ===== */
    .toolbar {
        display: flex;
        align-items: center;
        background: linear-gradient(135deg, #1e2a3a 0%, #252836 100%);
        border-bottom: 1px solid rgba(74,156,255,0.15);
        padding: 0 16px;
        flex-shrink: 0;
        height: 44px;
        gap: 10px;
    }
    .tabs {
        display: flex;
        gap: 0;
    }
    .tab {
        padding: 10px 20px;
        cursor: pointer;
        border: none;
        background: transparent;
        color: rgba(255,255,255,0.45);
        font-size: 13px;
        font-weight: 600;
        border-bottom: 2px solid transparent;
        transition: color 0.2s ease, border-color 0.2s ease;
        letter-spacing: 0.3px;
    }
    .tab:hover { color: rgba(255,255,255,0.75); }
    .tab.active {
        color: #f0f0f0;
        border-bottom-color: #4a9cff;
    }
    .search-box {
        margin-left: auto;
        padding: 7px 12px;
        background: rgba(0,0,0,0.25);
        border: 1px solid rgba(255,255,255,0.08);
        color: #ededed;
        border-radius: 6px;
        font-size: 12px;
        width: 280px;
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
    }
    .search-box::placeholder { color: rgba(255,255,255,0.2); }
    .search-box:focus {
        border-color: rgba(74,156,255,0.4);
        box-shadow: 0 0 0 3px rgba(74,156,255,0.08);
    }
    .btn-toolbar {
        background: rgba(255,255,255,0.04);
        color: rgba(255,255,255,0.6);
        border: 1px solid rgba(255,255,255,0.1);
        padding: 6px 14px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: all 0.15s ease;
        letter-spacing: 0.2px;
    }
    .btn-toolbar:hover {
        background: rgba(255,255,255,0.08);
        color: rgba(255,255,255,0.8);
    }

    /* ===== Content ===== */
    .content {
        flex: 1;
        overflow-y: auto;
        padding: 16px 24px 8px;
        min-height: 0;
    }

    /* ===== Package Card ===== */
    .pkg-card {
        background: linear-gradient(145deg, rgba(40,42,54,0.95) 0%, rgba(35,37,48,0.9) 100%);
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 10px;
        padding: 18px 20px;
        margin-bottom: 14px;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
        position: relative;
        animation: fadeIn 0.25s ease both;
    }
    .pkg-card:hover {
        border-color: rgba(74,156,255,0.2);
        box-shadow: 0 4px 20px rgba(0,0,0,0.2), 0 0 0 1px rgba(74,156,255,0.05);
    }
    .pkg-card:nth-child(2) { animation-delay: 0.05s; }
    .pkg-card:nth-child(3) { animation-delay: 0.1s; }
    .pkg-card:nth-child(4) { animation-delay: 0.15s; }
    .pkg-card:nth-child(5) { animation-delay: 0.2s; }

    @keyframes fadeIn {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: translateY(0); }
    }

    .pkg-header {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
    }
    .pkg-name {
        color: #5ba8ff;
        font-weight: 700;
        font-size: 15px;
        cursor: default;
        letter-spacing: 0.2px;
    }
    .pkg-version-badge {
        background: rgba(255,255,255,0.06);
        color: #a0a0b0;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.3px;
    }
    .btn-changelog {
        margin-left: auto;
        background: transparent;
        color: #5ba8ff;
        border: 1px solid rgba(74,156,255,0.3);
        padding: 4px 10px;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s ease;
    }
    .btn-changelog:hover {
        background: rgba(74,156,255,0.08);
    }

    .pkg-desc {
        color: rgba(255,255,255,0.6);
        margin: 8px 0;
        font-size: 13px;
        line-height: 1.5;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .pkg-release-notes {
        background: rgba(46,204,113,0.06);
        border-left: 3px solid #2ecc71;
        padding: 8px 12px;
        margin: 8px 0;
        font-size: 12px;
        color: rgba(255,255,255,0.55);
        border-radius: 0 6px 6px 0;
        line-height: 1.5;
    }

    .pkg-author {
        color: rgba(255,255,255,0.35);
        font-size: 11px;
        margin: 6px 0;
        display: flex;
        align-items: center;
        gap: 6px;
    }

    .pkg-footer {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-top: 12px;
        padding-top: 12px;
        border-top: 1px solid rgba(255,255,255,0.06);
        justify-content: flex-end;
    }

    .pkg-card-notes {
        margin: 4px 0;
    }
    .pkg-footer select {
        background: rgba(0,0,0,0.25);
        color: #ededed;
        border: 1px solid rgba(255,255,255,0.08);
        padding: 6px 10px;
        border-radius: 6px;
        font-size: 12px;
        min-width: 120px;
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
    }
    .pkg-footer select:focus {
        border-color: rgba(74,156,255,0.4);
        box-shadow: 0 0 0 3px rgba(74,156,255,0.08);
    }

    /* ===== Buttons ===== */
    .btn {
        border: none;
        padding: 8px 16px;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.2s ease;
        letter-spacing: 0.2px;
    }
    .btn:hover {
        transform: translateY(-1px);
    }
    .btn:active {
        transform: translateY(0);
        box-shadow: none;
    }
    .btn-primary {
        background: linear-gradient(135deg, #4a9cff 0%, #3d8bef 100%);
        color: #fff;
    }
    .btn-primary:hover {
        background: linear-gradient(135deg, #5aa8ff 0%, #4a9cff 100%);
        box-shadow: 0 2px 12px rgba(74,156,255,0.3);
    }
    .btn-danger {
        background: linear-gradient(135deg, #e74c3c 0%, #c0392b 100%);
        color: #fff;
    }
    .btn-danger:hover {
        background: linear-gradient(135deg, #f05545 0%, #e74c3c 100%);
        box-shadow: 0 2px 12px rgba(231,76,60,0.3);
    }
    .btn-warning {
        background: linear-gradient(135deg, #ffa726 0%, #fb8c00 100%);
        color: #fff;
    }
    .btn-warning:hover {
        background: linear-gradient(135deg, #ffb74d 0%, #ffa726 100%);
        box-shadow: 0 2px 12px rgba(255,167,38,0.3);
    }
    .btn-disabled {
        background: rgba(255,255,255,0.06);
        color: rgba(255,255,255,0.3);
        cursor: default;
        pointer-events: none;
    }
    .btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
        transform: none !important;
        box-shadow: none !important;
    }

    /* ===== Tags ===== */
    .tag-managed {
        background: rgba(74,156,255,0.12);
        color: #5ba8ff;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
    }
    .tag-local {
        background: rgba(255,167,38,0.12);
        color: #ffa726;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
    }
    .tag-missing {
        background: rgba(231,76,60,0.12);
        color: #e74c3c;
        padding: 3px 10px;
        border-radius: 12px;
        font-size: 11px;
        font-weight: 600;
    }

    .installed-at {
        color: rgba(255,255,255,0.35);
        font-size: 11px;
    }

    /* ===== Spinner ===== */
    .spinner-container {
        display: flex;
        justify-content: center;
        align-items: center;
        padding: 48px;
    }
    .spinner {
        width: 32px;
        height: 32px;
        border: 3px solid rgba(255,255,255,0.1);
        border-top-color: #4a9cff;
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }

    .empty-message {
        text-align: center;
        color: rgba(255,255,255,0.35);
        padding: 48px 24px;
        font-size: 14px;
    }

    /* ===== Status Bar ===== */
    .status-bar {
        background: linear-gradient(135deg, #1a1f2e 0%, #1e2030 100%);
        border-top: 1px solid rgba(255,255,255,0.06);
        padding: 0 12px;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
        height: 32px;
    }
    .btn-gear {
        background: none;
        border: none;
        color: rgba(255,255,255,0.4);
        display: flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        cursor: pointer;
        padding: 0;
        border-radius: 5px;
        transition: color 0.15s ease, background 0.15s ease;
        flex-shrink: 0;
    }
    .btn-gear:hover {
        color: rgba(255,255,255,0.8);
        background: rgba(255,255,255,0.07);
    }
    .status-text {
        flex: 1;
        color: rgba(255,255,255,0.45);
        font-size: 11px;
        font-weight: 500;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        padding: 2px 4px;
        border-radius: 3px;
        transition: color 0.15s ease, background 0.15s ease;
        letter-spacing: 0.2px;
    }
    .status-text:hover {
        color: rgba(255,255,255,0.75);
        background: rgba(255,255,255,0.05);
    }
    .status-text.error { color: #f87171; }

    /* ===== Settings Modal ===== */
    .settings-modal {
        background: linear-gradient(145deg, #1e2235 0%, #1a1d2e 100%);
        border: 1px solid rgba(74,156,255,0.15);
        border-radius: 12px;
        width: 620px;
        max-height: 80%;
        box-shadow: 0 12px 48px rgba(0,0,0,0.5);
        overflow: hidden;
        display: flex;
        flex-direction: column;
    }
    .settings-header {
        display: flex;
        align-items: center;
        padding: 14px 18px;
        border-bottom: 1px solid rgba(255,255,255,0.06);
        background: linear-gradient(135deg, #1e2a3a 0%, #252836 100%);
    }
    .settings-title {
        font-size: 14px;
        font-weight: 700;
        color: #f0f0f0;
        letter-spacing: 0.3px;
    }
    .settings-body {
        padding: 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
        overflow-y: auto;
        max-height: 500px;
    }
    .settings-section-title {
        color: rgba(255,255,255,0.5);
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        margin-bottom: 4px;
    }
    .registry-list {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .registry-item {
        background: rgba(0,0,0,0.2);
        border: 1px solid rgba(255,255,255,0.06);
        border-radius: 8px;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        position: relative;
    }
    .registry-item-header {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .registry-item-index {
        background: rgba(74,156,255,0.15);
        color: #5ba8ff;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-weight: 700;
        flex-shrink: 0;
    }
    .registry-item-fields {
        flex: 1;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .registry-field-row {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .registry-field-row label {
        color: rgba(255,255,255,0.45);
        font-size: 10px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        width: 48px;
        flex-shrink: 0;
    }
    .registry-field-row input {
        flex: 1;
        background: rgba(0,0,0,0.3);
        border: 1px solid rgba(255,255,255,0.08);
        color: #ededed;
        padding: 6px 10px;
        border-radius: 5px;
        font-size: 12px;
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
    }
    .registry-field-row input::placeholder { color: rgba(255,255,255,0.2); }
    .registry-field-row input:focus {
        border-color: rgba(74,156,255,0.4);
        box-shadow: 0 0 0 3px rgba(74,156,255,0.08);
    }
    .btn-remove-registry {
        background: rgba(231,76,60,0.1);
        color: #e74c3c;
        border: 1px solid rgba(231,76,60,0.2);
        width: 28px;
        height: 28px;
        border-radius: 6px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        font-weight: 700;
        flex-shrink: 0;
        transition: all 0.15s ease;
        align-self: flex-start;
        margin-top: 2px;
    }
    .btn-remove-registry:hover {
        background: rgba(231,76,60,0.2);
        color: #f87171;
    }
    .btn-add-registry {
        background: rgba(74,156,255,0.08);
        color: #5ba8ff;
        border: 1px dashed rgba(74,156,255,0.3);
        padding: 10px;
        border-radius: 8px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        text-align: center;
        transition: all 0.15s ease;
    }
    .btn-add-registry:hover {
        background: rgba(74,156,255,0.15);
        border-color: rgba(74,156,255,0.5);
    }
    .settings-row {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .settings-row label {
        color: rgba(255,255,255,0.5);
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        white-space: nowrap;
        width: 60px;
        flex-shrink: 0;
    }
    .settings-row input {
        flex: 1;
        background: rgba(0,0,0,0.3);
        border: 1px solid rgba(255,255,255,0.08);
        color: #ededed;
        padding: 7px 11px;
        border-radius: 6px;
        font-size: 12px;
        outline: none;
        transition: border-color 0.2s ease, box-shadow 0.2s ease;
    }
    .settings-row input::placeholder { color: rgba(255,255,255,0.2); }
    .settings-row input:focus {
        border-color: rgba(74,156,255,0.4);
        box-shadow: 0 0 0 3px rgba(74,156,255,0.08);
    }
    .settings-footer {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 14px 18px;
        border-top: 1px solid rgba(255,255,255,0.06);
        background: rgba(0,0,0,0.15);
        justify-content: flex-end;
    }

    /* ===== Log Modal ===== */
    .log-modal {
        background: linear-gradient(145deg, #14161f 0%, #1a1d2b 100%);
        border: 1px solid rgba(74,156,255,0.12);
        border-radius: 12px;
        width: 680px;
        max-height: 70%;
        display: flex;
        flex-direction: column;
        box-shadow: 0 12px 48px rgba(0,0,0,0.6);
        overflow: hidden;
    }
    .log-header {
        display: flex;
        align-items: center;
        padding: 13px 18px;
        border-bottom: 1px solid rgba(255,255,255,0.06);
        background: linear-gradient(135deg, #1e2a3a 0%, #252836 100%);
        flex-shrink: 0;
    }
    .log-title {
        font-size: 14px;
        font-weight: 700;
        color: #f0f0f0;
    }
    .log-body {
        flex: 1;
        overflow-y: auto;
        padding: 12px 16px;
        font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
        font-size: 11.5px;
        line-height: 1.7;
    }
    .log-entry {
        display: flex;
        gap: 8px;
        margin-bottom: 2px;
    }
    .log-time { color: rgba(255,255,255,0.3); flex-shrink: 0; }
    .log-msg { color: rgba(255,255,255,0.75); word-break: break-all; }
    .log-entry.error .log-msg { color: #f87171; }
    .log-empty {
        color: rgba(255,255,255,0.25);
        text-align: center;
        padding: 32px;
        font-size: 12px;
    }
    .log-footer {
        display: flex;
        align-items: center;
        padding: 10px 16px;
        border-top: 1px solid rgba(255,255,255,0.06);
        background: rgba(0,0,0,0.2);
        flex-shrink: 0;
        justify-content: flex-end;
    }

    /* ===== Modal ===== */
    .modal-overlay {
        position: fixed;
        top: 0; left: 0; right: 0; bottom: 0;
        background: rgba(0,0,0,0.65);
        z-index: 1000;
        display: flex;
        justify-content: center;
        align-items: center;
    }
    .modal-overlay.hidden { display: none; }
    .modal {
        background: linear-gradient(145deg, rgba(40,42,54,0.98) 0%, rgba(35,37,48,0.95) 100%);
        border: 1px solid rgba(255,255,255,0.07);
        border-radius: 12px;
        width: 620px;
        max-height: 80%;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 8px 40px rgba(0,0,0,0.4);
    }
    .modal-header {
        display: flex;
        align-items: center;
        padding: 16px 20px;
        border-bottom: 1px solid rgba(255,255,255,0.06);
        background: linear-gradient(135deg, #1e2a3a 0%, #252836 100%);
    }
    .modal-title {
        font-size: 16px;
        font-weight: 700;
        color: #f0f0f0;
        letter-spacing: 0.3px;
    }
    .modal-close {
        margin-left: auto;
        background: none;
        border: none;
        color: rgba(255,255,255,0.45);
        font-size: 20px;
        cursor: pointer;
        padding: 0 4px;
        transition: color 0.15s ease;
    }
    .modal-close:hover { color: #fff; }
    .modal-body {
        flex: 1;
        overflow-y: auto;
        padding: 16px 20px;
    }
    .changelog-entry {
        padding: 12px 0;
        border-bottom: 1px solid rgba(255,255,255,0.06);
    }
    .changelog-entry:last-child { border-bottom: none; }
    .changelog-ver {
        font-weight: 700;
        color: #5ba8ff;
        font-size: 13px;
    }
    .changelog-date {
        color: rgba(255,255,255,0.35);
        font-size: 11px;
        margin-left: 8px;
    }
    .changelog-current {
        background: rgba(74,156,255,0.12);
        color: #5ba8ff;
        padding: 2px 8px;
        border-radius: 12px;
        font-size: 10px;
        font-weight: 600;
        margin-left: 8px;
    }
    .changelog-notes {
        color: rgba(255,255,255,0.6);
        font-size: 12px;
        margin-top: 6px;
        white-space: pre-wrap;
        line-height: 1.5;
    }
    .changelog-no-notes {
        color: rgba(255,255,255,0.3);
        font-style: italic;
        font-size: 12px;
        margin-top: 6px;
    }

    /* ===== App Header ===== */
    .app-header {
        display: flex;
        align-items: center;
        gap: 14px;
        padding: 14px 20px 12px;
        background: linear-gradient(135deg, #1a2535 0%, #1e2030 100%);
        border-bottom: 1px solid rgba(74,156,255,0.12);
        flex-shrink: 0;
    }
    .app-header-icon {
        width: 36px;
        height: 36px;
        border-radius: 9px;
        background: linear-gradient(135deg, #4a9cff 0%, #6c5ce7 100%);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
        flex-shrink: 0;
        box-shadow: 0 3px 10px rgba(74,156,255,0.35);
    }
    .app-header-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .app-header-title {
        font-weight: 700;
        font-size: 15px;
        color: #f0f0f0;
        letter-spacing: 0.3px;
    }
    .app-header-subtitle {
        font-size: 11px;
        color: rgba(255,255,255,0.4);
        letter-spacing: 0.2px;
    }

    /* ===== Language Switcher ===== */
    .lang-switcher {
        display: flex;
        gap: 4px;
        margin-left: auto;
        margin-right: 12px;
    }
    .lang-btn {
        background: rgba(255,255,255,0.04);
        border: 1px solid rgba(255,255,255,0.08);
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 18px;
        cursor: pointer;
        transition: all 0.15s ease;
        line-height: 1;
    }
    .lang-btn:hover {
        background: rgba(255,255,255,0.1);
    }
    .lang-btn.active {
        background: rgba(74,156,255,0.15);
        border-color: rgba(74,156,255,0.4);
    }
</style>

<div class="app-header">
    <div class="app-header-icon">🔌</div>
    <div class="app-header-text">
        <div class="app-header-title" id="appHeaderTitle"></div>
        <div class="app-header-subtitle" id="appHeaderSubtitle"></div>
    </div>
</div>

<div class="toolbar">
    <div class="tabs" id="tabsContainer">
        <div class="tab active" data-tab="browse"></div>
        <div class="tab" data-tab="installed"></div>
        <div class="tab" data-tab="updates"></div>
    </div>
    <input class="search-box" type="text" id="searchBox" placeholder="">
    <button class="btn-toolbar" id="btnSearch"></button>
    <button class="btn-toolbar" id="btnRefresh"></button>
</div>

<div class="content" id="content"></div>

<div class="status-bar">
    <button class="btn-gear" id="btnGear" title=""><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
    <span class="status-text" id="statusText" title=""></span>
</div>

<!-- Settings Modal -->
<div class="modal-overlay hidden" id="settingsModal">
    <div class="settings-modal">
        <div class="settings-header">
            <span class="settings-title"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span id="settingsTitleText"></span></span>
            <div class="lang-switcher" id="langSwitcher">
                <button class="lang-btn" data-lang="zh" title="中文">🇨🇳</button>
                <button class="lang-btn" data-lang="en" title="English">🇺🇸</button>
            </div>
            <button class="modal-close" id="settingsClose">&times;</button>
        </div>
        <div class="settings-body">
            <div class="settings-section-title" id="registryListTitle"></div>
            <div class="registry-list" id="registryList"></div>
            <div class="btn-add-registry" id="btnAddRegistry"></div>
        </div>
        <div class="settings-footer">
            <button class="btn btn-warning" id="btnRestoreAll"></button>
            <button class="btn btn-primary" id="btnSaveConfig"></button>
        </div>
    </div>
</div>

<!-- Log Modal -->
<div class="modal-overlay hidden" id="logModal">
    <div class="log-modal">
        <div class="log-header">
            <span class="log-title"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg><span id="logTitleText"></span></span>
            <button class="modal-close" id="logClose">&times;</button>
        </div>
        <div class="log-body" id="logBody"></div>
        <div class="log-footer">
            <button class="btn btn-disabled" id="btnClearLog" style="pointer-events:auto;cursor:pointer;"></button>
        </div>
    </div>
</div>

<div class="modal-overlay hidden" id="changelogModal">
    <div class="modal">
        <div class="modal-header">
            <span class="modal-title" id="changelogTitle"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:6px"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg><span id="changelogTitleText"></span></span>
            <button class="modal-close" id="changelogClose">&times;</button>
        </div>
        <div class="modal-body" id="changelogBody">
        </div>
    </div>
</div>
`;

document.addEventListener('DOMContentLoaded', function() {
    // Inject TEMPLATE into body
    const tmp = document.createElement('div');
    tmp.innerHTML = TEMPLATE;
    while (tmp.firstChild) document.body.appendChild(tmp.firstChild);

    panel = {
        $: {
            tabsContainer: document.getElementById('tabsContainer'),
            searchBox: document.getElementById('searchBox'),
            content: document.getElementById('content'),
            registryList: document.getElementById('registryList'),
            btnAddRegistry: document.getElementById('btnAddRegistry'),
            btnSaveConfig: document.getElementById('btnSaveConfig'),
            btnRestoreAll: document.getElementById('btnRestoreAll'),
            statusText: document.getElementById('statusText'),
            settingsModal: document.getElementById('settingsModal'),
            settingsClose: document.getElementById('settingsClose'),
            logModal: document.getElementById('logModal'),
            logBody: document.getElementById('logBody'),
            logClose: document.getElementById('logClose'),
            btnClearLog: document.getElementById('btnClearLog'),
            btnGear: document.getElementById('btnGear'),
            changelogModal: document.getElementById('changelogModal'),
            changelogTitle: document.getElementById('changelogTitle'),
            changelogClose: document.getElementById('changelogClose'),
            changelogBody: document.getElementById('changelogBody'),
            btnSearch: document.getElementById('btnSearch'),
            btnRefresh: document.getElementById('btnRefresh'),
            appHeaderTitle: document.getElementById('appHeaderTitle'),
            appHeaderSubtitle: document.getElementById('appHeaderSubtitle'),
            settingsTitleText: document.getElementById('settingsTitleText'),
            registryListTitle: document.getElementById('registryListTitle'),
            logTitleText: document.getElementById('logTitleText'),
            langSwitcher: document.getElementById('langSwitcher'),
        },
    };

    _state = getInitialState();
    _searchDebounceTimer = null;

    const tabs = panel.$.tabsContainer.querySelectorAll('.tab');
    tabs.forEach(function(tab) {
        tab.addEventListener('click', function() {
            switchTab(tab.dataset.tab);
        });
    });

    const searchBox = panel.$.searchBox;
    searchBox.addEventListener('input', function(e) {
        const value = e.target.value;
        _state.searchQuery = value.trim();
        renderCurrentTab();
        clearTimeout(_searchDebounceTimer);
        if (_state.currentTab === 'browse') {
            _searchDebounceTimer = setTimeout(function() {
                if (value.trim()) {
                    _doServerSearch(value.trim());
                } else {
                    loadBrowseData();
                }
            }, 500);
        }
    });
    searchBox.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { doSearch(); }
    });

    panel.$.btnSearch.addEventListener('click', function() { doSearch(); });
    panel.$.btnRefresh.addEventListener('click', function() { doRefresh(); });
    panel.$.btnSaveConfig.addEventListener('click', function() { saveConfig(); });
    panel.$.btnRestoreAll.addEventListener('click', function() { restoreAll(); });

    // Add Registry button
    panel.$.btnAddRegistry.addEventListener('click', function() {
        const items = collectRegistriesFromUI();
        items.push({ name: '', url: '', auth: '' });
        renderRegistryList(items);
    });

    // Gear button -> open settings modal (reload config first)
    panel.$.btnGear.addEventListener('click', function() {
        loadConfig();
        panel.$.settingsModal.classList.remove('hidden');
    });
    panel.$.settingsClose.addEventListener('click', function() {
        panel.$.settingsModal.classList.add('hidden');
    });
    panel.$.settingsModal.addEventListener('click', function(e) {
        if (e.target === panel.$.settingsModal) panel.$.settingsModal.classList.add('hidden');
    });

    // Status text -> open log modal
    panel.$.statusText.addEventListener('click', function() {
        renderLogBody(panel.$.logBody);
        panel.$.logModal.classList.remove('hidden');
    });
    panel.$.logClose.addEventListener('click', function() {
        panel.$.logModal.classList.add('hidden');
    });
    panel.$.logModal.addEventListener('click', function(e) {
        if (e.target === panel.$.logModal) panel.$.logModal.classList.add('hidden');
    });
    panel.$.btnClearLog.addEventListener('click', function() {
        _logs.length = 0;
        renderLogBody(panel.$.logBody);
    });

    panel.$.changelogClose.addEventListener('click', function() { closeChangelog(); });
    panel.$.changelogModal.addEventListener('click', function(e) {
        if (e.target === panel.$.changelogModal) closeChangelog();
    });

    // Language switcher
    panel.$.langSwitcher.querySelectorAll('.lang-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
            setLanguage(btn.dataset.lang);
            updateUITexts();
        });
    });

    updateUITexts();
    loadConfig();
    loadInstalledMap();
    loadBrowseData();
});

function updateUITexts() {
    document.title = t('panel.appTitle');
    panel.$.appHeaderTitle.textContent = t('panel.appTitle');
    panel.$.appHeaderSubtitle.textContent = t('panel.appSubtitle');

    // Tabs
    panel.$.tabsContainer.querySelector('[data-tab="browse"]').textContent = t('browse.tab');
    panel.$.tabsContainer.querySelector('[data-tab="installed"]').textContent = t('installed.tab');
    panel.$.tabsContainer.querySelector('[data-tab="updates"]').textContent = t('updates.tab');

    // Re-apply active class after setting text
    panel.$.tabsContainer.querySelectorAll('.tab').forEach(function(tab) {
        tab.classList.toggle('active', tab.dataset.tab === _state.currentTab);
    });

    // Search & toolbar
    panel.$.searchBox.placeholder = t('browse.searchPlaceholder');
    panel.$.btnSearch.textContent = t('panel.search');
    panel.$.btnRefresh.textContent = t('panel.refresh');

    // Status bar
    panel.$.btnGear.title = t('panel.settings');
    panel.$.statusText.title = t('panel.statusTooltip');

    // Settings modal
    panel.$.settingsTitleText.textContent = t('panel.settings');
    panel.$.registryListTitle.textContent = t('config.registryListTitle');
    panel.$.btnAddRegistry.textContent = t('config.addRegistry');
    panel.$.btnRestoreAll.textContent = t('config.restoreAll');
    panel.$.btnSaveConfig.textContent = t('config.save');

    // Log modal
    panel.$.logTitleText.textContent = t('log.title');
    panel.$.btnClearLog.textContent = t('log.clear');

    // Language switcher active state
    panel.$.langSwitcher.querySelectorAll('.lang-btn').forEach(function(btn) {
        btn.classList.toggle('active', btn.dataset.lang === getLanguage());
    });

    // Re-render current tab to apply i18n
    renderCurrentTab();
}
