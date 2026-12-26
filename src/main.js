'use strict';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  session,
  shell
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {
  ProfileAutomation,
  ForegroundProcessWatcher,
  listProfiles,
  listMouseProfiles,
  listRunningProcesses
} = require('./automation');
const { createMouseWindow } = require('./mouse-window');
const { ensureDevicePage, initializeDevicePage } = require('./device-page');
const { createDeviceHub, isDeviceListURL } = require('./device-hub');
const { deviceType: knownDeviceType } = require('./device-types');
const { deviceSnapshot, requestDevice, selectDevice, manageDevice } = require('./device-management');
const { OfflineBackup } = require('./offline-backup');
const { loadConfigurator } = require('./configurator-load');

const CONFIGURATOR_URL = process.env.IPI_WRAPPER_URL || 'https://qbz.ipigame.cn/en-us/devices';
const TRUSTED_ORIGINS = new Set(['https://qbz.ipigame.cn']);
const SESSION_PARTITION = 'persist:ipi-keyboard';
const IS_SMOKE_TEST = process.env.IPI_WRAPPER_SMOKE_TEST === '1';
const IS_DIAGNOSTIC = process.env.IPI_WRAPPER_DIAGNOSTIC === '1';
const IS_LIVE_DIAGNOSTIC = process.env.IPI_WRAPPER_LIVE_DIAGNOSTIC === '1';
const IS_SETTINGS_SMOKE_TEST = process.env.IPI_SETTINGS_SMOKE_TEST === '1';
const IS_INTEGRATION_TEST = process.env.IPI_DUAL_DEVICE_TEST === '1';

let mainWindow;
let mouseWindow;
let settingsWindow;
let tray;
let automation;
let mouseAutomation;
let focusWatcher;
let activeSettingsDevice = 'keyboard';
let mouseStorageSeed = null;
let requestedView = 'keyboard';
let deviceHub;
let offlineBackup;
const readyDevices = new WeakSet();
const pairingParents = new Map();
const backupChecks = new Set();
const configuredSessions = new WeakSet();
const sessionWindows = new WeakMap();
const sessionDeviceKinds = new WeakMap();
let isQuitting = false;
let trayNoticeShown = false;
let deviceGrants = [];
let deviceAssignments = { keyboard: [], mouse: [] };
let currentTheme = 'dark';
const APP_ICON = path.join(__dirname, 'assets', 'icon.ico');

function grantsFile() {
  return path.join(app.getPath('userData'), 'device-grants.json');
}

function readGrants() {
  try {
    const parsed = JSON.parse(fs.readFileSync(grantsFile(), 'utf8'));
    deviceGrants = Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Could not read saved device permissions:', error);
    deviceGrants = [];
  }
  try {
    const data = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'device-assignments.json'), 'utf8'));
    deviceAssignments = { keyboard: Array.isArray(data.keyboard) ? data.keyboard : [], mouse: Array.isArray(data.mouse) ? data.mouse : [] };
  } catch { deviceAssignments = { keyboard: [], mouse: [] }; }
  for (const kind of ['keyboard','mouse']) {
    deviceAssignments[kind] = deviceAssignments[kind].filter(device => !knownDeviceType(device) || knownDeviceType(device) === kind);
  }
}

function writeGrants() {
  try {
    fs.mkdirSync(path.dirname(grantsFile()), { recursive: true });
    fs.writeFileSync(grantsFile(), JSON.stringify(deviceGrants, null, 2), 'utf8');
    fs.writeFileSync(path.join(app.getPath('userData'), 'device-assignments.json'), JSON.stringify(deviceAssignments, null, 2), 'utf8');
  } catch (error) {
    console.warn('Could not save device permissions:', error);
  }
}

function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

function isTrustedOrigin(value) {
  return TRUSTED_ORIGINS.has(normalizeOrigin(value));
}

function deviceFingerprint(deviceType, device) {
  return {
    deviceType,
    vendorId: device.vendorId,
    productId: device.productId,
    serialNumber: device.serialNumber || ''
  };
}

function sameDevice(left, right) {
  return (
    left.deviceType === right.deviceType &&
    left.vendorId === right.vendorId &&
    left.productId === right.productId &&
    left.serialNumber === right.serialNumber
  );
}

function rememberDevice(deviceType, device, kind = 'keyboard') {
  const fingerprint = deviceFingerprint(deviceType, device);
  if (!deviceGrants.some((grant) => sameDevice(grant, fingerprint))) {
    deviceGrants.push(fingerprint);
  }
  if (!deviceAssignments[kind].some(grant => sameDevice(grant, fingerprint))) deviceAssignments[kind].push(fingerprint);
  const other = kind === 'mouse' ? 'keyboard' : 'mouse';
  deviceAssignments[other] = deviceAssignments[other].filter(grant => !sameDevice(grant, fingerprint));
  writeGrants();
}

function describeDevice(device) {
  const name = device.productName || 'Unknown USB device';
  const vendor = Number(device.vendorId || 0).toString(16).padStart(4, '0').toUpperCase();
  const product = Number(device.productId || 0).toString(16).padStart(4, '0').toUpperCase();
  return `${name} (VID ${vendor}, PID ${product})`;
}

async function chooseDevice(deviceType, details, callback, parent = mainWindow, role) {
  const deviceName = role || (parent?.getTitle().includes('Mouse') ? 'mouse' : 'keyboard');
  const devices = (details.deviceList || []).filter(device => !knownDeviceType(device) || knownDeviceType(device) === deviceName);

  if (devices.length === 0) {
    await dialog.showMessageBox(parent, {
      type: 'info',
      title: 'No compatible device found',
      message: 'IPI could not find a compatible device.',
      detail: `Connect the ${deviceName} or its USB receiver, then try Initialize Device again.`,
      buttons: ['OK']
    });
    callback();
    return;
  }

  const buttons = devices.map(describeDevice);
  const cancelId = buttons.length;
  buttons.push('Cancel');

  const result = await dialog.showMessageBox(parent, {
    type: 'question',
    title: `Connect ${deviceName}`,
    message: `Choose the ${deviceName} to give this configurator access to:`,
    detail: `This ${deviceName} window will only reconnect to devices selected for it.`,
    buttons,
    cancelId,
    defaultId: 0,
    noLink: true
  });

  if (result.response === cancelId) {
    callback();
    return;
  }

  const selected = devices[result.response];
  rememberDevice(deviceType, selected, deviceName);
  callback(selected.deviceId);
}

function configureHardwarePermissions(appSession, getWindow = () => mainWindow, kind = 'keyboard') {
  offlineBackup?.attach(appSession,kind);
  sessionWindows.set(appSession, getWindow);
  sessionDeviceKinds.set(appSession, kind);
  if (configuredSessions.has(appSession)) return;
  configuredSessions.add(appSession);
  appSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) => {
    const origin = details.securityOrigin || details.requestingUrl || requestingOrigin;
    return (permission === 'hid' || permission === 'usb') && isTrustedOrigin(origin);
  });

  appSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = details.requestingUrl || '';
    callback((permission === 'hid' || permission === 'usb') && isTrustedOrigin(origin));
  });

  appSession.setDevicePermissionHandler((details) => {
    if (!isTrustedOrigin(details.origin)) return false;
    if (details.deviceType !== 'hid' && details.deviceType !== 'usb') return false;

    const requested = deviceFingerprint(details.deviceType, details.device);
    const kind = sessionDeviceKinds.get(appSession) || 'keyboard';
    const assigned = deviceAssignments[kind];
    const other = deviceAssignments[kind === 'mouse' ? 'keyboard' : 'mouse'];
    const knownKind = knownDeviceType(details.device);
    if ((knownKind && knownKind !== kind) || other.some(grant => sameDevice(grant, requested))) return false;
    // Retain known legacy pairings, while preventing both hosts from opening
    // the same hardware. Unknown models require one explicit role assignment.
    return deviceGrants.some((grant) => sameDevice(grant, requested)) &&
      (assigned.some(grant => sameDevice(grant, requested)) || (assigned.length === 0 && knownKind === kind));
  });

  appSession.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const role = sessionDeviceKinds.get(appSession);
    void chooseDevice('hid', details, callback, pairingParents.get(role) || sessionWindows.get(appSession)(), role);
  });

  appSession.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    const role = sessionDeviceKinds.get(appSession);
    void chooseDevice('usb', details, callback, pairingParents.get(role) || sessionWindows.get(appSession)(), role);
  });
}

function openExternal(url) {
  if (url.startsWith('https://') || url.startsWith('http://')) {
    void shell.openExternal(url);
  }
}

function registerMainWindowShortcuts(window) {
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || (!input.control && !input.meta) || input.alt) return;

    const opensSettings =
      input.code === 'Comma' ||
      (input.shift && (input.code === 'KeyP' || input.key?.toLowerCase() === 'p'));

    if (opensSettings) {
      event.preventDefault();
      createSettingsWindow();
    }
  });
}

function createWindow() {
  const appSession = session.fromPartition(
    IS_DIAGNOSTIC && !IS_LIVE_DIAGNOSTIC ? 'ipi-keyboard-diagnostic' : SESSION_PARTITION
  );
  configureHardwarePermissions(appSession);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 650,
    show: false,
    backgroundColor: '#101216',
    title: 'IPI Keyboard',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      session: appSession,
      preload: path.join(__dirname, 'configurator-preload.js'),
      additionalArguments: ['--ipi-device=keyboard', '--ipi-persistent'],
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
      devTools: true
    }
  });

  registerMainWindowShortcuts(mainWindow);
  mainWindow.webContents.on('did-finish-load', () => {
    automation && (automation.appliedProfile = '');
    void initializeDevicePage(mainWindow.webContents, 'keyboard').then(result=>{if(result?.ok)void verifyBackupReady('keyboard',mainWindow.webContents)}).catch(error=>console.warn('Keyboard initialization:',error.message));
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isTrustedOrigin(url)) {
      setImmediate(() => mainWindow.loadURL(url));
    } else {
      openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault();
    mainWindow.setTitle('IPI Keyboard');
  });

  mainWindow.webContents.on('dom-ready', () => {
    setTimeout(async () => {
      let currentUrl;
      try {
        currentUrl = new URL(mainWindow.webContents.getURL());
      } catch {
        return;
      }

      if (currentUrl.origin !== 'https://qbz.ipigame.cn') return;
      if (!['/zh-cn','/en-us','/zh-cn/devices','/en-us/devices'].includes(currentUrl.pathname.replace(/\/$/,''))) return;

      try {
        const changed = await mainWindow.webContents.executeJavaScript(`(() => {
          try {
            const stored = localStorage.getItem('appearance');
            if (!stored) return false;
            const appearance = JSON.parse(stored);
            if (appearance.localeManuallySet) return false;
            appearance.lastLocale = 'en-us';
            appearance.localeManuallySet = true;
            localStorage.setItem('appearance', JSON.stringify(appearance));
            return true;
          } catch {
            return false;
          }
        })()`);

        if (changed) void mainWindow.loadURL(CONFIGURATOR_URL);
      } catch (error) {
        console.warn('Could not set the initial IPI language:', error);
      }
    }, 1500);
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (readyDevices.has(mainWindow.webContents) && isDeviceListURL(url)) {
      event.preventDefault(); showDeviceHub(); return;
    }
    if (!isTrustedOrigin(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });

  if (IS_DIAGNOSTIC) {
    mainWindow.webContents.on('console-message', (details) => {
      console.log(`PAGE_CONSOLE=${JSON.stringify({
        level: details.level,
        message: details.message,
        lineNumber: details.lineNumber,
        sourceId: details.sourceId
      })}`);
    });

    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.log(`RENDER_PROCESS_GONE=${JSON.stringify(details)}`);
    });

    setTimeout(async () => {
      try {
        const result = await mainWindow.webContents.executeJavaScript(`({
          url: location.href,
          title: document.title,
          readyState: document.readyState,
          userAgent: navigator.userAgent,
          localStorage: Object.fromEntries(Object.entries(localStorage)),
          bodyText: document.body?.innerText?.slice(0, 1000) || '',
          bodyHtmlLength: document.body?.innerHTML?.length || 0,
          bodyHtmlStart: document.body?.innerHTML?.slice(0, 2000) || '',
          elementsAtCenter: document.elementsFromPoint(innerWidth / 2, innerHeight / 2).map((element) => ({
            tag: element.tagName,
            id: element.id,
            className: typeof element.className === 'string' ? element.className : ''
          })),
          frames: Array.from(document.querySelectorAll('iframe')).map((frame) => ({
            src: frame.src,
            width: frame.clientWidth,
            height: frame.clientHeight
          })),
          scripts: Array.from(document.scripts).map((script) => script.src).filter(Boolean)
        })`);
        console.log(`DIAGNOSTIC_RESULT=${JSON.stringify(result)}`);

        if (IS_LIVE_DIAGNOSTIC) {
          const liveResult = await mainWindow.webContents.executeJavaScript(`(() => {
            const roots = [];
            const candidates = [];
            const seen = new Set();
            const visit = (root, label) => {
              if (!root || seen.has(root)) return;
              seen.add(root);
              roots.push(label);
              for (const element of root.querySelectorAll('*')) {
                const text = (element.innerText || '').trim().replace(/\\s+/g, ' ');
                const data = Object.fromEntries(Object.entries(element.dataset || {}));
                if (
                  element.matches('button,[role="button"],[data-slot],[data-onboard]') &&
                  (text || Object.keys(data).length)
                ) {
                  candidates.push({
                    tag: element.tagName,
                    text: text.slice(0, 180),
                    className: typeof element.className === 'string' ? element.className : '',
                    data
                  });
                }
                if (element.shadowRoot) visit(element.shadowRoot, label + ' > ' + element.tagName + '#shadow');
                if (element.tagName === 'IFRAME') {
                  try { visit(element.contentDocument, label + ' > iframe'); } catch {}
                }
              }
            };
            visit(document, 'document');
            return { roots, candidates: candidates.slice(0, 500) };
          })()`);
          console.log(`LIVE_DIAGNOSTIC_RESULT=${JSON.stringify(liveResult)}`);
        }

        const image = await mainWindow.webContents.capturePage();
        fs.writeFileSync(path.join(process.cwd(), 'diagnostic.png'), image.toPNG());
        app.exit(0);
      } catch (error) {
        console.error('DIAGNOSTIC_ERROR', error);
        app.exit(1);
      }
    }, 10000);
  }

  if (IS_SMOKE_TEST) {
    mainWindow.webContents.once('dom-ready', () => {
      setTimeout(async () => {
        try {
          const result = await mainWindow.webContents.executeJavaScript(`({
            url: location.href,
            title: document.title,
            secureContext: window.isSecureContext,
            webHidAvailable: 'hid' in navigator,
            webUsbAvailable: 'usb' in navigator,
            visibleTextLength: document.body?.innerText?.trim().length || 0,
            initializeButtonVisible: Boolean(document.querySelector('.init-device-btn'))
          })`);
          console.log(`SMOKE_TEST_RESULT=${JSON.stringify(result)}`);
          app.exit(
            result.secureContext &&
            result.webHidAvailable &&
            result.visibleTextLength > 0 &&
            result.initializeButtonVisible
              ? 0
              : 1
          );
        } catch (error) {
          console.error('SMOKE_TEST_ERROR', error);
          app.exit(1);
        }
      }, 5000);
    });
  }

  mainWindow.webContents.on('did-fail-load', async (_event, errorCode, errorDescription, url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if(offlineBackup?.states.get('keyboard')?.mode==='offline')return;
    if(await offlineBackup?.recover('keyboard'))return;

    const result = await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Configurator unavailable',
      message: 'The IPI configurator could not be loaded.',
      detail: `${errorDescription}\n\n${url}\n\nCheck your internet connection and try again.`,
      buttons: ['Try again', 'Close'],
      defaultId: 0,
      cancelId: 1
    });

    if (result.response === 0) void mainWindow.loadURL(CONFIGURATOR_URL);
    else app.quit();
  });

  mainWindow.on('close', (event) => {
    if (
      !isQuitting &&
      !IS_SMOKE_TEST &&
      !IS_DIAGNOSTIC &&
      automation?.config.minimizeToTray
    ) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayNoticeShown && tray) {
        trayNoticeShown = true;
        tray.displayBalloon({
          title: 'IPI Keyboard is still running',
          content: 'Profile automation continues in the notification area.'
        });
      }
    } else if (!isQuitting && !IS_SMOKE_TEST && !IS_DIAGNOSTIC && !automation?.config.minimizeToTray) {
      app.quit();
    }
  });

  offlineBackup?.beginLoad('keyboard');
  mainWindow.ipiReady = loadConfigurator(mainWindow,CONFIGURATOR_URL);
}

async function verifyBackupReady(kind,contents) {
  const state=offlineBackup?.states.get(kind),candidate=state?.candidate;
  if(!offlineBackup?.enabled || state.mode!=='live' || !candidate || candidate.ready || candidate.failed || backupChecks.has(kind))return;
  backupChecks.add(kind);
  try {
    const snapshot=await deviceSnapshot(contents,kind);
    if(!snapshot.devices.some(device=>device.connected && device.active))return;
    const controls=await ensureDevicePage(contents,kind);
    if(controls.ok && offlineBackup.states.get(kind).candidate===candidate && !candidate.canceled)offlineBackup.markReady(kind);
  } catch {
    // A replacement document can invalidate a pending readiness query. Its
    // ready/device event retries against the current context instead.
  } finally {backupChecks.delete(kind);}
}

function showMainWindow() {
  requestedView = 'keyboard';
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  if (!IS_INTEGRATION_TEST) {
    mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  if (mouseWindow && !mouseWindow.isDestroyed()) mouseWindow.hide();
  deviceHub?.hide();
}

function showDeviceHub() {
  requestedView = 'devices';
  if (!deviceHub || deviceHub.isDestroyed()) {
    deviceHub = createDeviceHub({
      onDevice: device => device === 'mouse' ? void showMouseWindow() : showMainWindow(),
      onSettings: () => createSettingsWindow(activeSettingsDevice),
      onSource: () => void shell.openExternal('https://github.com/halsoy/ipi-keyboard-automation'),
      getAppInfo: () => ({version:app.getVersion(),offline:offlineBackup.status()}),
      onOffline: async action => {
        if(action==='clear')return offlineBackup.clear();
        if(action==='refresh' && !offlineBackup.enabled)return offlineBackup.status();
        if(typeof action==='boolean')await offlineBackup.setEnabled(action);
        if(action===true || action==='refresh') {
          for(const [kind,window] of [['keyboard',mainWindow],['mouse',mouseWindow]]) {
            if(!window || window.isDestroyed())continue;
            readyDevices.delete(window.webContents);offlineBackup.beginLoad(kind);
            window.ipiReady=loadConfigurator(window,CONFIGURATOR_URL);
          }
        }
        return offlineBackup.status();
      },
      getDevices: () => Promise.all([
        deviceSnapshot(mainWindow?.webContents,'keyboard'),
        deviceSnapshot(mouseWindow?.webContents,'mouse')
      ]),
      onPair: async kind => {
        const window = kind === 'mouse' ? ensureMouseWindow() : mainWindow;
        const engine = kind === 'mouse' ? mouseAutomation : automation;
        return manageDevice(engine, async () => {
          await window.ipiReady;
          pairingParents.set(kind,deviceHub);
          try {
            const result=await requestDevice(window.webContents);
            if(result.ok)void initializeDevicePage(window.webContents,kind).then(ready=>{if(ready?.ok)void verifyBackupReady(kind,window.webContents)});
            return result;
          } finally { pairingParents.delete(kind); }
        });
      },
      onSelect: async (kind,id) => {
        const window = kind === 'mouse' ? ensureMouseWindow() : mainWindow;
        const engine = kind === 'mouse' ? mouseAutomation : automation;
        const result=await manageDevice(engine,()=>selectDevice(window.webContents,id,kind));
        if(result.ok) { if(kind==='mouse')void showMouseWindow();else showMainWindow(); }
        return result;
      },
      onClose: () => { if (isQuitting) return false; if (automation?.config.minimizeToTray) return true; app.quit(); return false; }
    });
  }
  if (!IS_INTEGRATION_TEST) { deviceHub.show(); deviceHub.focus(); }
  mainWindow?.hide(); mouseWindow?.hide();
}

function ensureMouseWindow() {
  if (mouseWindow && !mouseWindow.isDestroyed()) return mouseWindow;
  mouseWindow = createMouseWindow({
    url: CONFIGURATOR_URL,
    configurePermissions: configureHardwarePermissions,
    beforeLoad: async () => {
      await mainWindow?.ipiReady;
      offlineBackup?.beginLoad('mouse');
      if (mainWindow && !mainWindow.isDestroyed() && isTrustedOrigin(mainWindow.webContents.getURL())) {
        try {
          mouseStorageSeed = await mainWindow.webContents.executeJavaScript('Object.fromEntries(Object.entries(localStorage))');
        } catch { mouseStorageSeed = null; }
      }
    },
    keepInTray: () => !isQuitting && automation?.config.minimizeToTray,
    onReady: () => {
      mouseStorageSeed = null;
      mouseAutomation && (mouseAutomation.appliedProfile = '');
      void initializeDevicePage(mouseWindow?.webContents, 'mouse').then(result=>{if(result?.ok)void verifyBackupReady('mouse',mouseWindow.webContents)}).catch(error=>console.warn('Mouse initialization:',error.message));
    },
    onDevices: showDeviceHub,
    isReady: contents => readyDevices.has(contents),
    onQuit: () => { if (!isQuitting) app.quit(); },
    onClosed: () => { mouseWindow = undefined; },
    onSettings: () => createSettingsWindow('mouse')
  });
  return mouseWindow;
}

async function showMouseWindow() {
  requestedView = 'mouse';
  const window = ensureMouseWindow();
  await window.ipiReady;
  if (isQuitting || window.isDestroyed() || requestedView !== 'mouse') return;
  if (!IS_INTEGRATION_TEST) {
    window.show();
    if (window.isMinimized()) window.restore();
    window.focus();
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  deviceHub?.hide();
}

function selectedAutomation(device = activeSettingsDevice) {
  return device === 'mouse' ? mouseAutomation : automation;
}

function automationState(device = activeSettingsDevice) {
  const state = selectedAutomation(device).getState();
  return { ...state, device, global: { launchAtLogin: automation.config.launchAtLogin, minimizeToTray: automation.config.minimizeToTray } };
}

function updateFocusWatcher() {
  const needed = [automation, mouseAutomation].some(engine => engine?.config.enabled && engine.config.activationMode === 'focused');
  if (needed && !focusWatcher) {
    focusWatcher = new ForegroundProcessWatcher({
      onChange: () => { void automation.tick(); void mouseAutomation.tick(); },
      onError: error => {
        for (const engine of [automation, mouseAutomation]) {
          if (engine.config.enabled && engine.config.activationMode === 'focused') engine.setStatus('error', error.message);
        }
      }
    });
    focusWatcher.start();
  } else if (!needed && focusWatcher) {
    focusWatcher.stop(); focusWatcher = undefined;
  }
}

function createSettingsWindow(device = 'keyboard') {
  activeSettingsDevice = device === 'mouse' ? 'mouse' : 'keyboard';
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('automation:device', automationState());
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 920,
    height: 780,
    minWidth: 700,
    minHeight: 620,
    show: !IS_SETTINGS_SMOKE_TEST && !IS_INTEGRATION_TEST,
    title: 'IPI Keyboard & Mouse — Profile Automation',
    icon: APP_ICON,
    backgroundColor: currentTheme === 'light' ? '#f5f5f8' : '#08090c',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (!IS_SETTINGS_SMOKE_TEST && !IS_INTEGRATION_TEST) {
    settingsWindow.once('ready-to-show', () => settingsWindow.show());
  }
  if (IS_SETTINGS_SMOKE_TEST) {
    settingsWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const result = await settingsWindow.webContents.executeJavaScript(`({
            title: document.title,
            hasEnabledToggle: Boolean(document.querySelector('#enabled')),
            hasActivationMode: Boolean(document.querySelector('#activation-mode')),
            hasDefaultProfile: Boolean(document.querySelector('#default-profile')),
            ruleCount: document.querySelectorAll('.rule').length,
            hasApi: Boolean(window.automationAPI)
          })`);
          console.log(`SETTINGS_SMOKE_TEST_RESULT=${JSON.stringify(result)}`);
          const image = await settingsWindow.webContents.capturePage();
          fs.writeFileSync(path.join(process.cwd(), 'settings-smoke.png'), image.toPNG());
          app.exit(
            result.hasEnabledToggle &&
            result.hasActivationMode &&
            result.hasDefaultProfile &&
            result.ruleCount > 0 &&
            result.hasApi
              ? 0
              : 1
          );
        } catch (error) {
          console.error('SETTINGS_SMOKE_TEST_ERROR', error);
          app.exit(1);
        }
      }, 4000);
    });
  }
  settingsWindow.on('closed', () => {
    settingsWindow = undefined;
  });
  void settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
}

function configureLaunchAtLogin() {
  if (IS_INTEGRATION_TEST || !automation || process.platform !== 'win32') return;
  const executable = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  app.setLoginItemSettings({
    openAtLogin: automation.config.launchAtLogin,
    path: executable,
    args: ['--hidden']
  });
}

function trayImage() {
  return nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 20, height: 20 });
}

function updateTray() {
  if (IS_SMOKE_TEST || IS_DIAGNOSTIC || IS_INTEGRATION_TEST) return;
  if (!tray) {
    const icon = trayImage();
    if (icon.isEmpty()) {
      console.warn('Could not create the notification-area icon.');
      return;
    }
    tray = new Tray(icon);
    tray.on('double-click', showMainWindow);
  }

  const enabled = automation?.config.enabled === true;
  tray.setToolTip(`IPI — Keyboard: ${automation?.lastStatus.message || 'Ready'} | Mouse: ${mouseAutomation?.lastStatus.message || 'Off'}`.slice(0,127));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'My devices', click: showDeviceHub },
      { label: 'Show IPI Keyboard', click: showMainWindow },
      { label: 'Show IPI Mouse', click: showMouseWindow },
      { label: 'Profile automation settings…', click: () => createSettingsWindow(activeSettingsDevice) },
      { type: 'separator' },
      {
        label: 'Enable keyboard automation',
        type: 'checkbox',
        checked: enabled,
        click: (item) => {
          automation.saveConfig({ ...automation.config, enabled: item.checked });
          updateFocusWatcher();
          configureLaunchAtLogin();
          createMenu();
          updateTray();
        }
      },
      {
        label: 'Enable mouse automation', type: 'checkbox', checked: mouseAutomation?.config.enabled === true,
        click: item => {
          ensureMouseWindow();
          mouseAutomation.saveConfig({ ...mouseAutomation.config, enabled: item.checked });
          updateFocusWatcher(); createMenu(); updateTray();
        }
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ])
  );
}

function registerAutomationIpc() {
  const fromConfigurator = (event) => Boolean(
    [mainWindow, mouseWindow].some(window => window && !window.isDestroyed() &&
      event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame) &&
    isTrustedOrigin(event.senderFrame?.url)
  );
  const fromSettings = event => settingsWindow && !settingsWindow.isDestroyed() &&
    event.sender === settingsWindow.webContents && event.senderFrame === settingsWindow.webContents.mainFrame;
  ipcMain.on('automation:bootstrap-storage', event => {
    event.returnValue = fromConfigurator(event) && event.sender === mouseWindow?.webContents ? mouseStorageSeed : null;
  });
  ipcMain.on('automation:device-ready', event => { if(fromConfigurator(event))readyDevices.add(event.sender); });
  ipcMain.on('automation:devices-changed', event => {
    if(!fromConfigurator(event))return;
    deviceHub?.refreshDevices();
    void verifyBackupReady(event.sender===mouseWindow?.webContents?'mouse':'keyboard',event.sender);
  });
  ipcMain.on('automation:device-reconnect', event => {
    if (!fromConfigurator(event)) return;
    const engine = event.sender === mouseWindow?.webContents ? mouseAutomation : automation;
    if (engine) engine.appliedProfile = '';
    deviceHub?.refreshDevices();
  });
  ipcMain.on('automation:show-devices', event => { if(fromConfigurator(event))showDeviceHub(); });
  ipcMain.on('automation:show-device', (event, device) => {
    if (!fromConfigurator(event) && !fromSettings(event)) return;
    if (device === 'mouse') showMouseWindow();
    else if (device === 'keyboard') showMainWindow();
  });
  ipcMain.on('automation:theme', (event, theme) => {
    if (!fromConfigurator(event) || !['light', 'dark'].includes(theme)) return;
    currentTheme = theme;
    nativeTheme.themeSource = theme;
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.setBackgroundColor(theme === 'light' ? '#f5f5f8' : '#08090c');
      settingsWindow.webContents.send('automation:theme', theme);
    }
  });
  ipcMain.handle('automation:get-theme', () => currentTheme);
  ipcMain.handle('automation:browse-executable', async (event) => {
    if (!settingsWindow || settingsWindow.isDestroyed() ||
      event.sender !== settingsWindow.webContents ||
      event.senderFrame !== settingsWindow.webContents.mainFrame) return null;
    const result = await dialog.showOpenDialog(settingsWindow, {
      title: 'Choose program/app',
      buttonLabel: 'Choose app',
      properties: ['openFile'],
      filters: [{ name: 'Windows executable', extensions: ['exe'] }]
    });
    return result.canceled || !result.filePaths[0] ? null : path.win32.basename(result.filePaths[0]);
  });
  ipcMain.on('automation:open-settings', (event) => {
    if (fromConfigurator(event)) createSettingsWindow(event.sender === mouseWindow?.webContents ? 'mouse' : 'keyboard');
  });
  ipcMain.handle('automation:get-state', event => fromSettings(event) ? automationState() : null);
  ipcMain.handle('automation:select-device', (event, device) => {
    if (!fromSettings(event) || !['keyboard','mouse'].includes(device)) return null;
    activeSettingsDevice = device;
    return automationState();
  });
  ipcMain.handle('automation:get-processes', event => fromSettings(event) ? listRunningProcesses() : []);
  ipcMain.handle('automation:get-profiles', async event => {
    if (!fromSettings(event)) return [];
    const device = activeSettingsDevice;
    const contents = device === 'mouse' ? ensureMouseWindow().webContents : mainWindow?.webContents;
    if (!(await ensureDevicePage(contents, device)).ok) return [];
    return device === 'mouse' ? listMouseProfiles(contents) : listProfiles(contents);
  });
  ipcMain.handle('automation:save', (event, config) => {
    if (!fromSettings(event)) return null;
    selectedAutomation().saveConfig(config);
    if (activeSettingsDevice === 'mouse') {
      if (config.enabled) ensureMouseWindow();
      if (automation.config.launchAtLogin !== config.launchAtLogin || automation.config.minimizeToTray !== config.minimizeToTray) {
        automation.saveConfig({ ...automation.config, launchAtLogin: config.launchAtLogin, minimizeToTray: config.minimizeToTray });
      }
    }
    updateFocusWatcher();
    configureLaunchAtLogin();
    createMenu();
    updateTray();
    return automationState();
  });
  ipcMain.handle('automation:refresh', async event => {
    if (!fromSettings(event)) return null;
    const engine = selectedAutomation();
    engine.appliedProfile = '';
    await engine.tick();
    return { ...engine.lastStatus };
  });
}

function createMenu() {
  const template = [
    {
      label: 'IPI Keyboard',
      submenu: [
        { label: 'Keyboard configurator', accelerator: 'CmdOrCtrl+1', click: showMainWindow },
        { label: 'Mouse configurator', accelerator: 'CmdOrCtrl+2', click: showMouseWindow },
        {
          label: 'Open configurator home',
          accelerator: 'Alt+Home',
          click: showDeviceHub
        },
        { label: 'Reload current configurator', accelerator: 'CmdOrCtrl+R', click: () => {
          const window = BrowserWindow.getFocusedWindow();
          if (window === mainWindow || window === mouseWindow) {
            readyDevices.delete(window.webContents);
            offlineBackup?.beginLoad(window===mouseWindow?'mouse':'keyboard');
            void window.loadURL(CONFIGURATOR_URL);
          }
        } },
        { type: 'separator' },
        {
          label: 'Profile automation settings…',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => createSettingsWindow(BrowserWindow.getFocusedWindow() === mouseWindow ? 'mouse' : 'keyboard')
        },
        {
          label: 'Enable keyboard automation',
          type: 'checkbox',
          checked: automation?.config.enabled === true,
          click: (item) => {
            automation.saveConfig({ ...automation.config, enabled: item.checked });
            updateFocusWatcher();
            configureLaunchAtLogin();
            createMenu();
            updateTray();
          }
        },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    if (commandLine.includes('--automation-settings')) createSettingsWindow();
    else showDeviceHub();
  });

  app.whenReady().then(() => {
    offlineBackup = new OfflineBackup({
      directory:path.join(app.getPath('userData'),'offline-backup'),
      onChange: state => { if(deviceHub && !deviceHub.isDestroyed())deviceHub.webContents.send('automation:hub-offline',state); },
      onFallback: kind => {
        const window=kind==='mouse'?mouseWindow:mainWindow;
        if(!window || window.isDestroyed() || isQuitting)return;
        readyDevices.delete(window.webContents);
        // Let the failed URLLoader unwind before replaying the same HTTPS URL.
        setTimeout(()=>{if(!window.isDestroyed() && !isQuitting && offlineBackup.states.get(kind)?.mode==='offline'){window.webContents.stop();window.ipiReady=loadConfigurator(window,CONFIGURATOR_URL)}},150);
      }
    });
    readGrants();
    createWindow();
    const getForegroundProcess = () => focusWatcher?.ready ? focusWatcher.current : null;
    const reportStatus = device => state => {
      if (settingsWindow && !settingsWindow.isDestroyed() && activeSettingsDevice === device) {
        settingsWindow.webContents.send('automation:status', { ...state, device });
      }
      if (tray) tray.setToolTip(`IPI — Keyboard: ${automation?.lastStatus.message || 'Off'} | Mouse: ${mouseAutomation?.lastStatus.message || 'Off'}`.slice(0,127));
    };
    automation = new ProfileAutomation({
      userDataPath: app.getPath('userData'),
      getWebContents: () => mainWindow?.webContents,
      getForegroundProcess,
      onStatus: reportStatus('keyboard')
    });
    mouseAutomation = new ProfileAutomation({
      userDataPath: app.getPath('userData'), device: 'mouse',
      getWebContents: () => mouseWindow?.webContents,
      getForegroundProcess, onStatus: reportStatus('mouse')
    });
    registerAutomationIpc();
    configureLaunchAtLogin();
    createMenu();
    updateTray();
    automation.start();
    mouseAutomation.start();
    updateFocusWatcher();
    ensureMouseWindow();
    if (!IS_SMOKE_TEST && !IS_DIAGNOSTIC && !IS_SETTINGS_SMOKE_TEST && !process.argv.includes('--hidden')) showDeviceHub();
    if (IS_SETTINGS_SMOKE_TEST || process.argv.includes('--automation-settings')) {
      createSettingsWindow();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showDeviceHub();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    automation?.stop();
    mouseAutomation?.stop();
    focusWatcher?.stop();
    offlineBackup?.close();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !automation?.config.minimizeToTray) app.quit();
  });
}
