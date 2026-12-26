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

function createDeviceHub({ onDevice, onSettings, onClose, getDevices, onPair, onSelect, getAppInfo, onOffline, onSource }) {
  const window = new BrowserWindow({
    width: 1120, height: 760, minWidth: 680, minHeight: 500, show: false,
    title: 'IPI — My devices', icon: path.join(__dirname, 'assets', 'icon.ico'),
    autoHideMenuBar: true, backgroundColor: '#0c0d12',
    webPreferences: { preload: path.join(__dirname, 'device-hub-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  const target = pathToFileURL(path.join(__dirname, 'device-hub.html')).href;
  const authorized = event => !window.isDestroyed() && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === target;
  const receive = (event, action) => {
    if (!authorized(event)) return;
    if (action === 'keyboard' || action === 'mouse') onDevice(action);
    else if (action === 'settings') onSettings();
    else if (action === 'source') onSource();
  };
  ipcMain.on('automation:hub-action', receive);
  ipcMain.handle('automation:hub-request', async (event, request) => {
    if (!authorized(event)) return null;
    if (request?.action === 'devices') return getDevices();
    if (request?.action === 'app-info') return getAppInfo();
    if (request?.action === 'offline' && [true,false,'refresh','clear'].includes(request.value))return onOffline(request.value);
    if (!['keyboard','mouse'].includes(request?.kind)) return null;
    if (request.action === 'pair') return onPair(request.kind);
    if (request.action === 'select' && typeof request.id === 'string') return onSelect(request.kind,request.id);
    return null;
  });
  let reading=false,refreshAgain=false;
  window.refreshDevices = async () => {
    if (window.isDestroyed() || !window.isVisible() || window.webContents.isLoading()) return;
    if (reading) { refreshAgain=true;return; }
    reading=true;
    try {
      const state=await getDevices();
      if (!window.isDestroyed() && window.isVisible()) window.webContents.send('automation:hub-devices',state);
    } catch (error) { console.warn('Device list refresh:',error.message); }
    finally {
      reading=false;
      if(refreshAgain) { refreshAgain=false;void window.refreshDevices(); }
    }
  };
  window.on('show',()=>void window.refreshDevices());
  window.webContents.on('did-finish-load',()=>void window.refreshDevices());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.on('close', event => { if (onClose()) { event.preventDefault(); window.hide(); } });
  window.on('closed', () => {
    ipcMain.removeListener('automation:hub-action', receive);
    ipcMain.removeHandler('automation:hub-request');
  });
  void window.loadFile(path.join(__dirname, 'device-hub.html'));
  return window;
}

module.exports = { createDeviceHub, isDeviceListURL };
