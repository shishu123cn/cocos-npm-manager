'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const url = require('url');

/**
 * Generic HTTP GET with redirect following, Basic Auth, and timeout support.
 */
function httpGet(reqUrl, options = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(reqUrl);
        const isHttps = parsed.protocol === 'https:';
        const transport = isHttps ? https : http;

        const reqOpts = {
            hostname: parsed.hostname,
            port: parsed.port || (isHttps ? 443 : 80),
            path: parsed.pathname + parsed.search,
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'User-Agent': 'cocos-npm-manager/1.0',
            },
            timeout: options.timeout || 30000,
        };

        if (isHttps && options.rejectUnauthorized === false) {
            reqOpts.rejectUnauthorized = false;
        }

        if (options.auth) {
            reqOpts.headers['Authorization'] = `Basic ${options.auth}`;
        }

        if (options.headers) {
            Object.assign(reqOpts.headers, options.headers);
        }

        const req = transport.request(reqOpts, (res) => {
            // Handle redirects
            if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
                const redirectUrl = new URL(res.headers.location, reqUrl).toString();
                const maxRedirects = options._redirectCount || 0;
                if (maxRedirects >= 5) {
                    reject(new Error('Too many redirects'));
                    return;
                }
                resolve(httpGet(redirectUrl, Object.assign({}, options, { _redirectCount: maxRedirects + 1 })));
                return;
            }

            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf-8');
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve({ statusCode: res.statusCode, body, headers: res.headers });
                } else {
                    const err = new Error(`HTTP ${res.statusCode}: ${body.substring(0, 200)}`);
                    err.statusCode = res.statusCode;
                    err.body = body;
                    reject(err);
                }
            });
        });

        req.on('error', reject);
        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Request timeout: ${reqUrl}`));
        });
        req.end();
    });
}

/**
 * Search the npm registry.
 */
async function search(query, registry, opts = {}) {
    const base = registry.replace(/\/+$/, '');
    const size = opts.size || 50;
    const searchUrl = `${base}/-/v1/search?text=${encodeURIComponent(query || '')}&size=${size}`;

    const res = await httpGet(searchUrl, opts);
    const data = JSON.parse(res.body);

    let packages;
    if (data.objects && Array.isArray(data.objects)) {
        // Standard npm search API format
        packages = data.objects.map((obj) => {
            const pkg = obj.package || obj;
            return {
                name: pkg.name,
                version: pkg.version,
                description: pkg.description || '',
                author: extractAuthor(pkg),
                releaseNote: pkg.releaseNote || '',    
            };
        });
    } else if (Array.isArray(data)) {
        // Direct array format
        packages = data.map((pkg) => ({
            name: pkg.name,
            version: pkg.version,
            description: pkg.description || '',
            author: extractAuthor(pkg),
            releaseNote: pkg.releaseNote || '',
        }));
    } else {
        packages = [];
    }

    return packages;
}

/**
 * List all packages from the registry using a 3-tier fallback strategy.
 */
async function listAll(registry, opts = {}) {
    // Strategy 1: Empty keyword search with large size
    try {
        const results = await search('', registry, Object.assign({}, opts, { size: 200 }));
        if (results.length > 0) return results;
    } catch (e) {
        console.warn('[cocos-npm-manager] listAll strategy 1 failed:', e.message);
    }

    // Strategy 2: /-/all endpoint
    try {
        const base = registry.replace(/\/+$/, '');
        const res = await httpGet(`${base}/-/all`, opts);
        const data = JSON.parse(res.body);
        const packages = [];
        for (const key of Object.keys(data)) {
            if (key === '_updated') continue;
            const pkg = data[key];
            if (pkg && pkg.name) {
                packages.push({
                    name: pkg.name,
                    version: pkg['dist-tags'] ? pkg['dist-tags'].latest : (pkg.version || ''),
                    description: pkg.description || '',
                    author: extractAuthor(pkg),
                    releaseNote: pkg.releaseNote || '',
                });
            }
        }
        if (packages.length > 0) return packages;
    } catch (e) {
        console.warn('[cocos-npm-manager] listAll strategy 2 failed:', e.message);
    }

    // Strategy 3: Wildcard search
    try {
        return await search('*', registry, Object.assign({}, opts, { size: 200 }));
    } catch (e) {
        console.warn('[cocos-npm-manager] listAll strategy 3 failed:', e.message);
        return [];
    }
}

/**
 * Get full package metadata including all versions.
 */
async function getPackageInfo(name, registry, opts = {}) {
    const base = registry.replace(/\/+$/, '');
    // Encode scoped packages: @scope/name → @scope%2fname
    const encodedName = name.startsWith('@')
        ? `@${encodeURIComponent(name.substring(1))}`
        : encodeURIComponent(name);
    const infoUrl = `${base}/${encodedName}`;

    const res = await httpGet(infoUrl, opts);
    const data = JSON.parse(res.body);

    const distTags = data['dist-tags'] || {};
    const latest = distTags.latest || '';
    const allVersions = data.versions || {};
    const time = data.time || {};

    // Sort versions by semver descending
    const versionList = Object.keys(allVersions).sort((a, b) => compareSemver(b, a));

    // Extract info from the latest version
    const latestData = allVersions[latest] || {};
    const author = extractAuthor(data) || extractAuthor(latestData);
    const description = data.description || latestData.description || '';
    const releaseNote = latestData.releaseNote || latestData.changelog || latestData.changes || latestData.release_notes || '';

    return {
        name: data.name || name,
        latest,
        description,
        author,
        releaseNote,
        versions: versionList,
        allVersions,
        time,
        distTags,
    };
}

/**
 * Download a tarball to the specified path (streaming).
 */
function downloadTarball(tarballUrl, destPath, opts = {}) {
    return new Promise((resolve, reject) => {
        const doDownload = (downloadUrl, redirectCount) => {
            if (redirectCount > 5) {
                reject(new Error('Too many redirects'));
                return;
            }

            const parsed = new URL(downloadUrl);
            const isHttps = parsed.protocol === 'https:';
            const transport = isHttps ? https : http;

            const reqOpts = {
                hostname: parsed.hostname,
                port: parsed.port || (isHttps ? 443 : 80),
                path: parsed.pathname + parsed.search,
                method: 'GET',
                headers: { 'User-Agent': 'cocos-npm-manager/1.0' },
                timeout: opts.timeout || 60000,
            };

            if (isHttps && opts.rejectUnauthorized === false) {
                reqOpts.rejectUnauthorized = false;
            }

            if (opts.auth) {
                reqOpts.headers['Authorization'] = `Basic ${opts.auth}`;
            }

            const req = transport.request(reqOpts, (res) => {
                if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
                    const redirectUrl = new URL(res.headers.location, downloadUrl).toString();
                    doDownload(redirectUrl, redirectCount + 1);
                    return;
                }

                if (res.statusCode < 200 || res.statusCode >= 300) {
                    reject(new Error(`Download failed with HTTP ${res.statusCode}`));
                    return;
                }

                const ws = fs.createWriteStream(destPath);
                res.pipe(ws);
                ws.on('finish', () => {
                    ws.close();
                    resolve(destPath);
                });
                ws.on('error', reject);
            });

            req.on('error', reject);
            req.on('timeout', () => {
                req.destroy();
                reject(new Error(`Download timeout: ${downloadUrl}`));
            });
            req.end();
        };

        doDownload(tarballUrl, 0);
    });
}

/**
 * Simple semver comparison: returns negative if a < b, 0 if equal, positive if a > b.
 */
function compareSemver(a, b) {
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

    // Pre-release versions sort before release versions
    if (va.pre && !vb.pre) return -1;
    if (!va.pre && vb.pre) return 1;
    if (va.pre && vb.pre) return va.pre < vb.pre ? -1 : (va.pre > vb.pre ? 1 : 0);

    return 0;
}

/**
 * Extract author string from package metadata.
 * Priority: author → publisher → maintainers
 */
function extractAuthor(pkg) {
    if (!pkg) return '';

    if (pkg.author) {
        if (typeof pkg.author === 'string') return pkg.author;
        if (pkg.author.name) return pkg.author.name;
    }

    if (pkg.publisher) {
        if (typeof pkg.publisher === 'string') return pkg.publisher;
        if (pkg.publisher.username) return pkg.publisher.username;
        if (pkg.publisher.name) return pkg.publisher.name;
    }

    if (pkg.maintainers && Array.isArray(pkg.maintainers) && pkg.maintainers.length > 0) {
        const m = pkg.maintainers[0];
        if (typeof m === 'string') return m;
        return m.name || m.username || '';
    }

    return '';
}

module.exports = {
    httpGet,
    search,
    listAll,
    getPackageInfo,
    downloadTarball,
    compareSemver,
    extractAuthor,
};
