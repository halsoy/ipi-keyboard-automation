'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { switchMouseProfile, listMouseProfiles } = require('./mouse-profiles');
const { ensureDevicePage } = require('./device-page');

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  activationMode: 'focused',
  defaultProfile: 'Onboard Profile 1',
  rules: [
    {
      processName: 'Wardogs.exe',
      profile: 'FPS'
    }
  ],
  pollIntervalMs: 3000,
  launchAtLogin: false,
  minimizeToTray: true
});

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeConfig(value = {}, defaults = DEFAULT_CONFIG) {
  const rules = Array.isArray(value.rules)
    ? value.rules
        .map((rule) => ({
          processName: cleanText(rule?.processName),
          profile: cleanText(rule?.profile)
        }))
        .filter((rule) => rule.processName && rule.profile)
    : defaults.rules.map((rule) => ({ ...rule }));

  const requestedInterval = Number(value.pollIntervalMs);
  const pollIntervalMs = Number.isFinite(requestedInterval)
    ? Math.min(30000, Math.max(1000, Math.round(requestedInterval)))
    : DEFAULT_CONFIG.pollIntervalMs;

  return {
    enabled: value.enabled === true,
    activationMode: value.activationMode === 'running' ? 'running' : 'focused',
    defaultProfile: cleanText(value.defaultProfile) || defaults.defaultProfile,
    rules,
    pollIntervalMs,
    launchAtLogin: value.launchAtLogin === true,
    minimizeToTray: value.minimizeToTray !== false
  };
}

function listForegroundProcess() {
  if (process.platform !== 'win32') return Promise.resolve('');

  const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class IpiForegroundWindow {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
for ($attempt = 0; $attempt -lt 4; $attempt++) {
  $windowHandle = [IpiForegroundWindow]::GetForegroundWindow()
  $foregroundProcessId = [uint32]0
  [void][IpiForegroundWindow]::GetWindowThreadProcessId($windowHandle, [ref]$foregroundProcessId)
  $foregroundProcess = Get-Process -Id $foregroundProcessId -ErrorAction SilentlyContinue
  if ($null -ne $foregroundProcess) {
    Write-Output ($foregroundProcess.ProcessName + '.exe')
    exit 0
  }
  Start-Sleep -Milliseconds 50
}
`;

  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(cleanText(stdout.split(/\r?\n/).find((line) => cleanText(line)) || ''));
      }
    );
  });
}

class ForegroundProcessWatcher {
  constructor({ onChange = () => {}, onError = () => {}, settleMs = 600 } = {}) {
    this.onChange = onChange;
    this.onError = onError;
    this.settleMs = settleMs;
    this.child = null;
    this.current = '';
    this.pending = '';
    this.buffer = '';
    this.settleTimer = null;
    this.stopping = false;
    this.ready = false;
  }

  start() {
    if (process.platform !== 'win32' || this.child) return;
    this.stopping = false;
    const script = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class IpiFocusWatcher {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
$lastProcessName = ''
while ($true) {
  $windowHandle = [IpiFocusWatcher]::GetForegroundWindow()
  $foregroundProcessId = [uint32]0
  [void][IpiFocusWatcher]::GetWindowThreadProcessId($windowHandle, [ref]$foregroundProcessId)
  $foregroundProcess = Get-Process -Id $foregroundProcessId -ErrorAction SilentlyContinue
  $processName = if ($null -eq $foregroundProcess) { '<none>' } else { $foregroundProcess.ProcessName + '.exe' }
  if ($processName -ne $lastProcessName) {
    Write-Output $processName
    [Console]::Out.Flush()
    $lastProcessName = $processName
  }
  Start-Sleep -Milliseconds 250
}
`;

    this.child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() || '';
      for (const line of lines) this.queue(line === '<none>' ? '' : cleanText(line));
    });

    let errorText = '';
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      errorText += chunk;
    });
    this.child.on('error', (error) => {
      if (!this.stopping) this.onError(error);
    });
    this.child.on('close', (code) => {
      this.child = null;
      if (!this.stopping && code !== 0) {
        this.onError(new Error(cleanText(errorText) || `Focus watcher stopped with code ${code}.`));
      }
    });
  }

  queue(processName) {
    if (processName === this.pending && this.settleTimer) return;
    this.pending = processName;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (this.ready && this.current === this.pending) return;
      this.ready = true;
      this.current = this.pending;
      this.onChange(this.current);
    }, this.settleMs);
  }

  stop() {
    this.stopping = true;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    if (this.child) this.child.kill();
    this.child = null;
    this.current = '';
    this.pending = '';
    this.buffer = '';
    this.ready = false;
  }
}

function listRunningProcesses() {
  if (process.platform !== 'win32') return Promise.resolve([]);

  return new Promise((resolve, reject) => {
    execFile(
      'tasklist.exe',
      ['/FO', 'CSV', '/NH'],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }

        const names = new Set();
        for (const line of stdout.split(/\r?\n/)) {
          const match = line.match(/^"((?:[^"]|"")*)"/);
          if (!match) continue;
          const name = match[1].replace(/""/g, '"').trim();
          if (name) names.add(name);
        }
        resolve([...names].sort((left, right) => left.localeCompare(right)));
      }
    );
  });
}

async function switchProfileByName(webContents, requestedProfile) {
  if (!webContents || webContents.isDestroyed()) {
    return { ok: false, reason: 'The IPI window is not ready.' };
  }

  const target = cleanText(requestedProfile);
  if (!target) return { ok: false, reason: 'No target profile was configured.' };

  return webContents.executeJavaScript(`(async () => {
    const targetName = ${JSON.stringify(target)};
    const normalize = (value) => String(value || '').trim().replace(/\\s+/g, ' ').toLocaleLowerCase();
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    const getRoots = () => {
      const roots = [];
      const seen = new Set();
      const visit = (root) => {
        if (!root || seen.has(root)) return;
        seen.add(root);
        roots.push(root);
        for (const element of root.querySelectorAll('*')) {
          if (element.shadowRoot) visit(element.shadowRoot);
          if (element.tagName === 'IFRAME') {
            try { visit(element.contentDocument); } catch {}
          }
        }
      };
      visit(document);
      return roots;
    };

    const find = (selector) => {
      for (const root of getRoots()) {
        const match = root.querySelector(selector);
        if (match) return match;
      }
      return null;
    };

    const all = (selector) => getRoots().flatMap((root) => [...root.querySelectorAll(selector)]);
    const trigger = find('[data-slot="profile-trigger"]');
    if (!trigger) {
      return {
        ok: false,
        reason: 'The IPI profile selector is not available. Connect the keyboard and keep the sidebar expanded.'
      };
    }

    if (normalize(trigger.innerText) === normalize(targetName)) {
      return { ok: true, alreadyActive: true, profile: trigger.innerText.trim() };
    }

    trigger.click();
    const clickableFor = (element) => {
      let current = element;
      for (let depth = 0; current && depth < 7; depth += 1, current = current.parentElement) {
        if (
          current.matches?.('button, [role="button"], [role="menuitem"], [role="option"], a, [tabindex]') ||
          current.classList?.contains('hover:cursor-pointer') ||
          current.classList?.contains('cursor-pointer')
        ) return current;
      }
      return element;
    };

    let targetElement = null;
    for (let attempt = 0; attempt < 32 && !targetElement; attempt += 1) {
      await wait(125);
      const exactMatches = all('*').filter((element) =>
        element !== trigger && normalize(element.innerText) === normalize(targetName)
      );
      targetElement = exactMatches.find((element) =>
        ![...element.children].some((child) => normalize(child.innerText) === normalize(targetName))
      ) || exactMatches.at(-1) || null;
    }

    if (!targetElement) {
      trigger.click();
      return { ok: false, reason: 'Profile not found: ' + targetName };
    }

    const clickable = clickableFor(targetElement);
    clickable.scrollIntoView?.({ block: 'nearest' });
    clickable.focus?.({ preventScroll: true });
    clickable.click();

    for (let attempt = 0; attempt < 40; attempt += 1) {
      await wait(250);
      const updatedTrigger = find('[data-slot="profile-trigger"]');
      if (updatedTrigger && normalize(updatedTrigger.innerText) === normalize(targetName)) {
        return { ok: true, profile: updatedTrigger.innerText.trim() };
      }
    }

    return { ok: false, reason: 'IPI did not confirm the profile change in time.' };
  })()`);
}

async function listProfiles(webContents) {
  if (!webContents || webContents.isDestroyed()) return [];

  return webContents.executeJavaScript(`(async () => {
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const normalize = (value) => String(value || '').trim().replace(/\\s+/g, ' ');
    const getRoots = () => {
      const roots = [];
      const seen = new Set();
      const visit = (root) => {
        if (!root || seen.has(root)) return;
        seen.add(root);
        roots.push(root);
        for (const element of root.querySelectorAll('*')) {
          if (element.shadowRoot) visit(element.shadowRoot);
          if (element.tagName === 'IFRAME') {
            try { visit(element.contentDocument); } catch {}
          }
        }
      };
      visit(document);
      return roots;
    };
    const find = (selector) => {
      for (const root of getRoots()) {
        const match = root.querySelector(selector);
        if (match) return match;
      }
      return null;
    };
    const all = (selector) => getRoots().flatMap((root) => [...root.querySelectorAll(selector)]);

    const trigger = find('[data-slot="profile-trigger"]');
    if (!trigger) return [];
    trigger.click();
    await wait(250);

    const names = all('*')
      .filter((element) => {
        if (element.children.length !== 0 || !normalize(element.innerText)) return false;
        const parent = element.parentElement;
        return Boolean(
          parent &&
          parent.classList.contains('group') &&
          parent.classList.contains('flex') &&
          parent.classList.contains('hover:cursor-pointer')
        );
      })
      .map((element) => normalize(element.innerText));

    trigger.click();
    return [...new Set(names)];
  })()`);
}

class ProfileAutomation {
  constructor({ userDataPath, getWebContents, onStatus = () => {}, device = 'keyboard', getForegroundProcess = null, switchProfile = null }) {
    this.device = device === 'mouse' ? 'mouse' : 'keyboard';
    this.defaults = this.device === 'mouse' ? { ...DEFAULT_CONFIG, defaultProfile: '', rules: [] } : DEFAULT_CONFIG;
    this.configPath = path.join(userDataPath, this.device === 'mouse' ? 'automation-mouse.json' : 'automation.json');
    this.getWebContents = getWebContents;
    this.getForegroundProcess = getForegroundProcess;
    this.switchProfile = switchProfile || (this.device === 'mouse' ? switchMouseProfile : switchProfileByName);
    this.onStatus = onStatus;
    this.config = this.readConfig();
    this.timer = null;
    this.focusWatcher = null;
    this.tickRunning = false;
    this.managementBusy = false;
    this.revision = 0;
    this.desiredProfile = '';
    this.appliedProfile = '';
    this.lastStatus = { state: 'idle', message: 'Automation is off.' };
  }

  readConfig() {
    try {
      return normalizeConfig(JSON.parse(fs.readFileSync(this.configPath, 'utf8')), this.defaults);
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not read automation settings:', error);
      return normalizeConfig(this.defaults, this.defaults);
    }
  }

  saveConfig(nextConfig) {
    this.config = normalizeConfig(nextConfig, this.defaults);
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    const temporaryPath = `${this.configPath}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(this.config, null, 2), 'utf8');
    fs.renameSync(temporaryPath, this.configPath);
    this.desiredProfile = '';
    this.appliedProfile = '';
    this.restart();
    return this.getState();
  }

  getState() {
    return {
      config: JSON.parse(JSON.stringify(this.config)),
      status: { ...this.lastStatus }
    };
  }

  setStatus(state, message, details = {}) {
    this.lastStatus = { state, message, ...details, updatedAt: new Date().toISOString() };
    this.onStatus(this.getState());
  }

  start() {
    this.restart();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.focusWatcher?.stop();
    this.focusWatcher = null;
  }

  restart() {
    this.revision += 1;
    this.stop();
    if (!this.config.enabled) {
      this.setStatus('idle', 'Automation is off.');
      return;
    }

    this.setStatus(
      'watching',
      this.config.activationMode === 'focused'
        ? 'Watching which app has focus.'
        : 'Watching for configured apps.'
    );
    if (this.config.activationMode === 'focused' && !this.getForegroundProcess) {
      this.focusWatcher = new ForegroundProcessWatcher({
        onChange: () => void this.tick(),
        onError: (error) => this.setStatus('error', error.message)
      });
      this.focusWatcher.start();
    } else {
      void this.tick();
    }
    this.timer = setInterval(() => void this.tick(), this.config.pollIntervalMs);
  }

  async tick() {
    if (this.tickRunning || this.managementBusy || !this.config.enabled) return;
    this.tickRunning = true;
    const revision = this.revision;

    try {
      let activeRule;
      let foregroundProcess = '';
      if (this.config.activationMode === 'focused') {
        const focused = this.getForegroundProcess ? this.getForegroundProcess() : this.focusWatcher?.current;
        if (focused === null || focused === undefined) return;
        foregroundProcess = focused;
        const foregroundLower = path.win32.basename(foregroundProcess).toLocaleLowerCase();
        activeRule = this.config.rules.find(
          (rule) => path.win32.basename(rule.processName).toLocaleLowerCase() === foregroundLower
        );
      } else {
        const running = await listRunningProcesses();
        if (revision !== this.revision || !this.config.enabled) return;
        const runningLower = new Set(running.map((name) => name.toLocaleLowerCase()));
        activeRule = this.config.rules.find((rule) =>
          runningLower.has(path.win32.basename(rule.processName).toLocaleLowerCase())
        );
      }
      const desired = activeRule?.profile || this.config.defaultProfile;
      if (!desired) {
        this.setStatus('waiting', 'Choose a default profile for the mouse before enabling automation.');
        return;
      }
      // Configurator documents are retained while the device chooser is shown.
      // Loads/reconnects invalidate this cache in main; unchanged focus needs no
      // renderer scan or hardware write.
      if (this.appliedProfile === desired) return;

      const page = await ensureDevicePage(this.getWebContents(), this.device);
      if (revision !== this.revision || !this.config.enabled) return;
      if (!page.ok) {
        this.appliedProfile = '';
        this.setStatus('waiting', page.reason, { profile: desired });
        return;
      }
      if (page.opened) this.appliedProfile = '';

      if (desired !== this.desiredProfile) {
        this.desiredProfile = desired;
        this.appliedProfile = '';
      }

      if (this.appliedProfile === desired) return;

      const result = await this.switchProfile(this.getWebContents(), desired);
      if (revision !== this.revision || !this.config.enabled) {
        this.appliedProfile = '';
        return;
      }
      if (result.ok) {
        this.appliedProfile = desired;
        const source = activeRule ? activeRule.processName : 'default';
        this.setStatus('active', `Profile “${desired}” is active.`, {
          profile: desired,
          source,
          gameRunning: Boolean(activeRule),
          gameFocused: this.config.activationMode === 'focused' && Boolean(activeRule),
          foregroundProcess
        });
      } else {
        this.setStatus('waiting', result.reason, {
          profile: desired,
          source: activeRule?.processName || 'default'
        });
      }
    } catch (error) {
      this.setStatus('error', error instanceof Error ? error.message : String(error));
    } finally {
      this.tickRunning = false;
      if (revision !== this.revision && this.config.enabled) void this.tick();
    }
  }
}

module.exports = {
  DEFAULT_CONFIG,
  ForegroundProcessWatcher,
  ProfileAutomation,
  listForegroundProcess,
  listProfiles,
  listMouseProfiles,
  listRunningProcesses,
  normalizeConfig,
  switchProfileByName
};
