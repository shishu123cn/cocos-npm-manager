'use strict';

const { BrowserWindow } = require('electron');
const { join } = require('path');

const PANEL = {
    width: 1100,
    height: 720,
    minWidth: 960,
    minHeight: 640,
};

let win = null;

function open() {
    if (win) {
        win.show();
        win.focus();
        return;
    }

    win = new BrowserWindow({
        width: PANEL.width,
        height: PANEL.height,
        minWidth: PANEL.minWidth,
        minHeight: PANEL.minHeight,
        title: 'Cocos NPM Manager',
        autoHideMenuBar: true,
        resizable: true,
        show: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        },
    });

    win.on('closed', () => {
        win = null;
    });

    win.on('ready-to-show', () => {
        win.show();
    });

    const htmlPath = join(__dirname, '../panels/default/index.html');
    win.loadURL(`file://${htmlPath}`);
}

module.exports = { open };
