'use strict';
const { BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function isDeviceListURL(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://qbz.ipigame.cn' && /^\/(?:en-us|zh-cn)(?:\/devices)?\/?$/.test(url.pathname);
  } catch { return false; }
}

function createDeviceHub({ onDevice, onSettings, onClose }) {
  const window = new BrowserWindow({
    width: 900, height: 560, minWidth: 620, minHeight: 420, show: false,
    title: 'IPI — My devices', icon: path.join(__dirname, 'assets', 'icon.ico'),
    autoHideMenuBar: true, backgroundColor: '#0c0d12',
    webPreferences: { preload: path.join(__dirname, 'device-hub-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  const target = pathToFileURL(path.join(__dirname, 'device-hub.html')).href;
  const receive = (event, action) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== target) return;
    if (action === 'keyboard' || action === 'mouse') onDevice(action);
    else if (action === 'settings') onSettings();
  };
  ipcMain.on('automation:hub-action', receive);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => { if (onClose()) { event.preventDefault(); window.hide(); } });
  window.on('closed', () => ipcMain.removeListener('automation:hub-action', receive));
  void window.loadFile(path.join(__dirname, 'device-hub.html'));
  return window;
}

module.exports = { createDeviceHub, isDeviceListURL };
