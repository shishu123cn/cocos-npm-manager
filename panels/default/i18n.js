'use strict';

const path = require('path');

const langs = {
    zh: require(path.join(__dirname, '../../i18n/zh')),
    en: require(path.join(__dirname, '../../i18n/en')),
};

let currentLang = 'zh';

function resolve(obj, key) {
    return key.split('.').reduce(function(o, k) {
        return o && o[k] !== undefined ? o[k] : undefined;
    }, obj);
}

function t(key, params) {
    const dict = langs[currentLang] || langs.zh;
    let str = resolve(dict, key);
    if (str === undefined) {
        str = resolve(langs.zh, key);
    }
    if (str === undefined) return key;
    if (params && typeof str === 'string') {
        Object.keys(params).forEach(function(k) {
            str = str.replace(new RegExp('\\{' + k + '\\}', 'g'), String(params[k]));
        });
    }
    return str;
}

function setLanguage(lang) {
    if (langs[lang]) {
        currentLang = lang;
        try { localStorage.setItem('cnm-lang', lang); } catch(e) {}
    }
}

function getLanguage() {
    return currentLang;
}

// Initialize from localStorage
try {
    const saved = localStorage.getItem('cnm-lang');
    if (saved && langs[saved]) {
        currentLang = saved;
    }
} catch(e) {}

module.exports = { t, setLanguage, getLanguage };
