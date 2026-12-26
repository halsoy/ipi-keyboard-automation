'use strict';
const { BrowserWindow, session, shell } = require('electron');
const path = require('node:path');
const { isDeviceListURL } = require('./device-hub');
const { loadConfigurator } = require('./configurator-load');

function createMouseWindow({ url, configurePermissions, keepInTray, onReady, onClosed, onSettings, onDevices, onQuit, isReady = () => false, beforeLoad = async () => {} }) {
  const mouseSession = session.fromPartition('persist:ipi-mouse');
  const window = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 650,
    show: false, title: 'IPI Mouse — Hazi II X', backgroundColor: '#101216',
    icon: path.join(__dirname, 'assets', 'icon.ico'), autoHideMenuBar: true,
    webPreferences: {
      session: mouseSession, preload: path.join(__dirname, 'configurator-preload.js'),
      additionalArguments: ['--ipi-device=mouse', '--ipi-persistent'],
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, backgroundThrottling: false
    }
  });
  configurePermissions(mouseSession, () => window, 'mouse');
  const trusted = url => { try { return new URL(url).origin === 'https://qbz.ipigame.cn'; } catch { return false; } };
  const external = url => { if (/^https?:/.test(url)) void shell.openExternal(url); };
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (trusted(url)) setImmediate(() => { if (!window.isDestroyed()) void window.loadURL(url); });
    else external(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isReady(window.webContents) && isDeviceListURL(url)) { event.preventDefault(); onDevices(); return; }
    if (!trusted(url)) { event.preventDefault(); external(url); }
  });
  window.on('page-title-updated', event => { event.preventDefault(); window.setTitle('IPI Mouse — Hazi II X'); });
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt &&
      (input.code === 'Comma' || (input.shift && input.code === 'KeyP'))) {
      event.preventDefault(); onSettings();
    }
  });
  window.webContents.on('did-finish-load', () => {
    onReady();
    // IPI's outer host supplies English to the mouse sub-app after connection.
    void window.webContents.executeJavaScript(`(() => {
      try { const data=JSON.parse(localStorage.getItem('appearance')||'null');
        if(!data || data.localeManuallySet)return false;
        data.lastLocale='en-us';data.localeManuallySet=true;localStorage.setItem('appearance',JSON.stringify(data));return true;
      }catch{return false}
    })()`).then(changed => { if (changed && !window.isDestroyed()) void window.loadURL(url); }).catch(console.warn);
  });
  window.on('close', event => { if (keepInTray()) { event.preventDefault(); window.hide(); } else onQuit?.(); });
  window.on('closed', onClosed);
  window.ipiReady = beforeLoad().then(() => {
    if (!window.isDestroyed()) return loadConfigurator(window,url);
  }).catch(error => console.warn('Mouse configurator could not load:', error.message));
  return window;
}
module.exports = { createMouseWindow };
