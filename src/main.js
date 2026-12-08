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
  listProfiles,
  listRunningProcesses
} = require('./automation');

const CONFIGURATOR_URL = process.env.IPI_WRAPPER_URL || 'https://qbz.ipigame.cn/en-us';
const TRUSTED_ORIGINS = new Set(['https://qbz.ipigame.cn']);
const SESSION_PARTITION = 'persist:ipi-keyboard';
const IS_SMOKE_TEST = process.env.IPI_WRAPPER_SMOKE_TEST === '1';
const IS_DIAGNOSTIC = process.env.IPI_WRAPPER_DIAGNOSTIC === '1';
const IS_LIVE_DIAGNOSTIC = process.env.IPI_WRAPPER_LIVE_DIAGNOSTIC === '1';
const IS_SETTINGS_SMOKE_TEST = process.env.IPI_SETTINGS_SMOKE_TEST === '1';

let mainWindow;
let settingsWindow;
let tray;
let automation;
let isQuitting = false;
let trayNoticeShown = false;
let deviceGrants = [];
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
}

function writeGrants() {
  try {
    fs.mkdirSync(path.dirname(grantsFile()), { recursive: true });
    fs.writeFileSync(grantsFile(), JSON.stringify(deviceGrants, null, 2), 'utf8');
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

function rememberDevice(deviceType, device) {
  const fingerprint = deviceFingerprint(deviceType, device);
  if (!deviceGrants.some((grant) => sameDevice(grant, fingerprint))) {
    deviceGrants.push(fingerprint);
    writeGrants();
  }
}

function describeDevice(device) {
  const name = device.productName || 'Unknown USB device';
  const vendor = Number(device.vendorId || 0).toString(16).padStart(4, '0').toUpperCase();
  const product = Number(device.productId || 0).toString(16).padStart(4, '0').toUpperCase();
  return `${name} (VID ${vendor}, PID ${product})`;
}

async function chooseDevice(deviceType, details, callback) {
  const devices = details.deviceList || [];

  if (devices.length === 0) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'No compatible device found',
      message: 'IPI Keyboard could not find a compatible USB device.',
      detail: 'Connect the keyboard directly by USB, then try Initialize Device again.',
      buttons: ['OK']
    });
    callback();
    return;
  }

  const buttons = devices.map(describeDevice);
  const cancelId = buttons.length;
  buttons.push('Cancel');

  const result = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: 'Connect keyboard',
    message: 'Choose the keyboard to give the IPI configurator access to:',
    detail: 'Only the IPI configurator is allowed to use this permission.',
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
  rememberDevice(deviceType, selected);
  callback(selected.deviceId);
}

function configureHardwarePermissions(appSession) {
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
    return deviceGrants.some((grant) => sameDevice(grant, requested));
  });

  appSession.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    void chooseDevice('hid', details, callback);
  });

  appSession.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    void chooseDevice('usb', details, callback);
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
    show: !IS_SMOKE_TEST && !IS_DIAGNOSTIC && !process.argv.includes('--hidden'),
    backgroundColor: '#101216',
    title: 'IPI Keyboard',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      session: appSession,
      preload: path.join(__dirname, 'configurator-preload.js'),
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
      if (currentUrl.pathname !== '/zh-cn' && currentUrl.pathname !== '/en-us') return;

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

        if (changed) void mainWindow.loadURL('https://qbz.ipigame.cn/en-us');
      } catch (error) {
        console.warn('Could not set the initial IPI language:', error);
      }
    }, 1500);
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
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
    }
  });

  void mainWindow.loadURL(CONFIGURATOR_URL);
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 920,
    height: 780,
    minWidth: 700,
    minHeight: 620,
    show: !IS_SETTINGS_SMOKE_TEST,
    title: 'IPI Keyboard — Profile Automation',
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
  if (!IS_SETTINGS_SMOKE_TEST) {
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
  if (!automation || process.platform !== 'win32') return;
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
  if (IS_SMOKE_TEST || IS_DIAGNOSTIC) return;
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
  tray.setToolTip(`IPI Keyboard — ${automation?.lastStatus.message || 'Ready'}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show IPI Keyboard', click: showMainWindow },
      { label: 'Profile automation settings…', click: createSettingsWindow },
      { type: 'separator' },
      {
        label: 'Enable profile automation',
        type: 'checkbox',
        checked: enabled,
        click: (item) => {
          automation.saveConfig({ ...automation.config, enabled: item.checked });
          configureLaunchAtLogin();
          createMenu();
          updateTray();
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
    mainWindow && !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    isTrustedOrigin(event.senderFrame?.url)
  );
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
    if (fromConfigurator(event)) createSettingsWindow();
  });
  ipcMain.handle('automation:get-state', () => automation.getState());
  ipcMain.handle('automation:get-processes', () => listRunningProcesses());
  ipcMain.handle('automation:get-profiles', () => listProfiles(mainWindow?.webContents));
  ipcMain.handle('automation:save', (_event, config) => {
    const state = automation.saveConfig(config);
    configureLaunchAtLogin();
    createMenu();
    updateTray();
    return state;
  });
  ipcMain.handle('automation:refresh', async () => {
    automation.appliedProfile = '';
    await automation.tick();
    return { ...automation.lastStatus };
  });
}

function createMenu() {
  const template = [
    {
      label: 'IPI Keyboard',
      submenu: [
        {
          label: 'Open configurator home',
          accelerator: 'Alt+Home',
          click: () => void mainWindow?.loadURL(CONFIGURATOR_URL)
        },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.reload() },
        { type: 'separator' },
        {
          label: 'Profile automation settings…',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: createSettingsWindow
        },
        {
          label: 'Enable profile automation',
          type: 'checkbox',
          checked: automation?.config.enabled === true,
          click: (item) => {
            automation.saveConfig({ ...automation.config, enabled: item.checked });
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
    else showMainWindow();
  });

  app.whenReady().then(() => {
    readGrants();
    createWindow();
    automation = new ProfileAutomation({
      userDataPath: app.getPath('userData'),
      getWebContents: () => mainWindow?.webContents,
      onStatus: (state) => {
        if (settingsWindow && !settingsWindow.isDestroyed()) {
          settingsWindow.webContents.send('automation:status', state);
        }
        if (tray) tray.setToolTip(`IPI Keyboard — ${state.status.message}`);
      }
    });
    registerAutomationIpc();
    configureLaunchAtLogin();
    createMenu();
    updateTray();
    automation.start();
    if (IS_SETTINGS_SMOKE_TEST || process.argv.includes('--automation-settings')) {
      createSettingsWindow();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    automation?.stop();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !automation?.config.minimizeToTray) app.quit();
  });
}
