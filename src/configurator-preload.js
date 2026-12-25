'use strict';

const { ipcRenderer, contextBridge } = require('electron');

if (process.argv.includes('--ipi-persistent') && window.top === window && location.origin === 'https://qbz.ipigame.cn') {
  contextBridge.executeInMainWorld({func:()=>performance.setResourceTimingBufferSize(1500)});
  try {
    const appearance = JSON.parse(localStorage.getItem('appearance') || '{}');
    if (!appearance.localeManuallySet) {
      appearance.lastLocale = 'en-us'; appearance.localeManuallySet = true;
      localStorage.setItem('appearance', JSON.stringify(appearance));
    }
  } catch { /* Leave malformed vendor data untouched. */ }
}

// Copy the old shared session's browser-saved mouse profiles once, before IPI runs.
// Keep device permissions in the existing main-process grant store.
if (process.argv.includes('--ipi-device=mouse') && window.top === window && location.origin === 'https://qbz.ipigame.cn') {
  try {
    if (!localStorage.getItem('ipi-wrapper-mouse-storage-v1')) {
      const seed = ipcRenderer.sendSync('automation:bootstrap-storage');
      if (seed && typeof seed === 'object') {
        for (const [key, value] of Object.entries(seed)) {
          if (typeof value === 'string' && localStorage.getItem(key) === null) localStorage.setItem(key, value);
        }
        localStorage.setItem('ipi-wrapper-mouse-storage-v1', '1');
      }
    }
  } catch (error) { console.warn('Could not migrate previous mouse settings:', error.message); }
}

// Keep the launcher in the isolated preload; expose no local APIs to IPI scripts.
window.addEventListener('DOMContentLoaded', () => {
  if (window.top !== window || location.origin !== 'https://qbz.ipigame.cn') return;
  const device = process.argv.includes('--ipi-device=mouse') ? 'mouse' : 'keyboard';
  const persistent = process.argv.includes('--ipi-persistent');
  let retained = false;
  let guardInstalled = false;
  if(persistent) {
    document.addEventListener('ipi-wrapper-show-devices', () => ipcRenderer.send('automation:show-devices'));
    let update;
    document.addEventListener('ipi-wrapper-devices-changed', () => {
      clearTimeout(update);update=setTimeout(()=>ipcRenderer.send('automation:devices-changed'),250);
    });
    for (const event of ['connect','disconnect']) navigator.hid?.addEventListener(event,()=>ipcRenderer.send('automation:device-reconnect'));
  }
  const preserveDevice = roots => {
    if(!persistent || (retained && guardInstalled))return;
    const ready = roots.some(root=>root.querySelector(device==='mouse'?'.left-menu-bar .el-menu-item':'[data-slot="profile-trigger"]'));
    if(ready && !retained) { retained=true;ipcRenderer.send('automation:device-ready'); }
    // Install a Vue Router guard rather than letting IPI unmount its Wujie
    // configurator. Only a fixed UI event crosses back to the isolated preload.
    try { guardInstalled = Boolean(contextBridge.executeInMainWorld({func: ready => {
      const state=window.__ipiRetainedDevice ||= {ready:false,router:null};
      state.ready ||= ready;
      const stores=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s;
      const store=stores && [...stores.values()].find(value=>Array.isArray(value.devices) && typeof value.switchDevice==='function');
      if(store?.$subscribe && !state.deviceSubscription) {
        state.deviceSubscription=store.$subscribe(()=>document.dispatchEvent(new Event('ipi-wrapper-devices-changed')),{detached:true});
      }
      const router=document.querySelector('#app')?.__vue_app__?.config.globalProperties.$router;
      if(!router)return false;
      if(state.router===router)return true;
      state.router=router;
      router.beforeEach(to=>{
        if(state.ready && /^\/(?:en-us|zh-cn)(?:\/devices)?\/?$/.test(to.path)) {
          document.dispatchEvent(new Event('ipi-wrapper-show-devices'));return false;
        }
      });
      return true;
    },args:[ready]})); } catch(error) { console.warn('Could not retain IPI device page:',error.message); }
  };

  const host = document.createElement('span');
  host.id = 'ipi-wrapper-launcher';
  host.style.cssText = 'display:none;align-items:center;gap:6px;flex-shrink:0;margin-right:12px;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      :host { --accent:#b9a5ff;--text:#e9eaf0;--panel:#16131e;--border:#665387;--hover:#251d35; }
      :host([data-theme="light"]) { --accent:#6b46c1;--text:#24202e;--panel:#f4f0ff;--border:#c9bce8;--hover:#e9e0fa; }
      button { display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;
        border:1px solid var(--border);border-radius:4px;background:var(--panel);color:var(--text);
        font:600 12px 'Segoe UI',sans-serif;white-space:nowrap;cursor:pointer; }
      button:hover { background:var(--hover);border-color:var(--accent); }
      button:focus-visible { outline:2px solid var(--accent);outline-offset:3px; }
      svg { width:17px;height:17px;stroke:var(--accent);fill:none;stroke-width:1.5; }
    </style>
    <button id="show-other-device" type="button" title="Keep this device connected while opening the other configurator">${device === 'mouse' ? 'Keyboard settings' : 'Mouse settings'}</button>
    ${persistent ? '<button id="show-devices" type="button">My devices</button>' : ''}
    <button id="open-automation" type="button" title="Open profile automation settings (Ctrl+Shift+P)">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"/></svg>
      Profile automation
    </button>`;
  root.querySelector('#open-automation').addEventListener('click', () => ipcRenderer.send('automation:open-settings'));
  root.querySelector('#show-other-device').addEventListener('click', () => ipcRenderer.send('automation:show-device', device === 'mouse' ? 'keyboard' : 'mouse'));
  root.querySelector('#show-devices')?.addEventListener('click',()=>ipcRenderer.send('automation:show-devices'));
  let lastTheme;
  const syncTheme = () => {
    const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    host.dataset.theme = theme;
    if (theme !== lastTheme) {
      lastTheme = theme;
      ipcRenderer.send('automation:theme', theme);
    }
  };
  new MutationObserver(syncTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  syncTheme();

  const observed = new WeakSet();
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; mount(); }, 150);
  };
  const getRoots = () => {
    const roots = [];
    const visit = (doc) => {
      if (!doc || roots.includes(doc)) return;
      roots.push(doc);
      for (const element of doc.querySelectorAll('wujie-app,iframe')) {
        if (element.shadowRoot) visit(element.shadowRoot);
        if (element.tagName === 'IFRAME') {
          try { visit(element.contentDocument); } catch {}
          if (!observed.has(element)) {
            observed.add(element);
            element.addEventListener('load', schedule);
          }
        }
      }
    };
    visit(document);
    return roots;
  };
  const mount = () => {
    const roots=getRoots();
    preserveDevice(roots);
    for (const doc of roots) {
      if (!observed.has(doc)) {
        observed.add(doc);
        new MutationObserver(schedule).observe(doc, { childList: true, subtree: true });
      }
      // Element Plus on the home screen; Lucide/Radix in the connected configurator.
      const candidates = doc.querySelectorAll(
        '#theme-toggle, [data-slot="theme-trigger"], [data-slot="theme-toggle"], .el-icon.cursor-pointer.select-none, ' +
        'svg.lucide-moon, svg.lucide-sun, svg.lucide-sun-moon, ' +
        '[aria-label*="theme" i], [title*="theme" i], [data-testid="theme-toggle"]'
      );
      for (const candidate of candidates) {
        const control = candidate.closest('button,[role="button"],.el-icon') || candidate;
        const rect = control.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.top > 100 || rect.left < 250) continue;
        // The connected view puts each icon inside a fixed 36px square. Insert
        // beside that wrapper, not inside it, so flex layout reserves our width.
        let anchor = control;
        while (anchor.parentElement) {
          const parent = anchor.parentElement;
          const box = parent.getBoundingClientRect();
          const siblings = [...parent.children].filter(element => element !== host);
          if (siblings.length !== 1 || box.width > 64 || box.height > 64 ||
            !parent.classList.contains('aspect-square')) break;
          anchor = parent;
        }
        if (host.parentNode !== anchor.parentNode || host.nextSibling !== anchor) {
          anchor.before(host);
          host.style.display = 'inline-flex';
        }
        return;
      }
    }
    // Hide during transitions instead of covering configurator controls.
    host.style.display = 'none';
    // attachShadow itself does not emit a DOM mutation; retry while IPI initializes.
    setTimeout(schedule, 500);
  };
  mount();
});
