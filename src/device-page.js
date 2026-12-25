'use strict';

const preparing = new WeakMap();
const initializing = new WeakMap();

// Open IPI's connected device card, using its normal router/controller handler.
// A USB connection on the device-list page alone does not mount profile controls.
function ensureDevicePage(webContents, requestedDevice, { allowEntry = false } = {}) {
  const device = requestedDevice === 'mouse' ? 'mouse' : 'keyboard';
  if (!webContents || webContents.isDestroyed()) return Promise.resolve({ ok:false, reason:`Open the ${device} window and connect the device.` });
  const existing = preparing.get(webContents);
  if (existing) return existing;
  const work = webContents.executeJavaScript(`(async () => {
    const device = ${JSON.stringify(device)};
    const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
    const roots = () => {
      const found=[], seen=new Set();
      const visit=root=>{
        if(!root || seen.has(root))return;seen.add(root);found.push(root);
        for(const element of root.querySelectorAll('*')) {
          if(element.shadowRoot)visit(element.shadowRoot);
          if(element.tagName==='IFRAME'){try{visit(element.contentDocument)}catch{}}
        }
      };visit(document);return found;
    };
    const ready = () => {
      const documents=roots();
      if(documents.some(root=>[...root.querySelectorAll('.el-loading-mask')].some(mask=>mask.getBoundingClientRect().height>0)))return false;
      return documents.some(root=>{
        const control=root.querySelector(device==='keyboard'?'[data-slot="profile-trigger"]':'.left-menu-bar .el-menu-item');
        return control && !control.disabled && control.getAttribute('aria-disabled')!=='true' && Boolean(control.textContent.trim());
      });
    };
    const stableReady = async () => { if(!ready())return false;if(!${JSON.stringify(allowEntry)})return true;await wait(250);return ready(); };
    if(await stableReady())return {ok:true};
    if(!${JSON.stringify(allowEntry)})return {ok:false,reason:'Open the '+device+' settings in its own window to resume profile automation. Navigation is left under your control.'};
    if(roots().some(root=>[...root.querySelectorAll('.el-loading-mask')].some(mask=>mask.getBoundingClientRect().height>0)))return {ok:false,reason:'IPI is still loading the '+device+' connection.'};
    const cards = [...new Set(roots().flatMap(root=>[...root.querySelectorAll('.el-card.cursor-pointer')]))];
    const matching = cards.filter(card=>{
      const image=card.querySelector('img');
      if(!image || !card.getBoundingClientRect().width || card.classList.contains('opacity-60') || card.getAttribute('aria-disabled')==='true')return false;
      // IPI's current Devices component adds w-auto only to keyboard artwork.
      const type=card.getAttribute('data-device-type') || (image.classList.contains('w-auto')?'keyboard':'mouse');
      return type===device;
    });
    if(matching.length>1)return {ok:false,reason:'More than one '+device+' is connected. Open the intended device card in its own window.'};
    if(matching.length===0)return {ok:false,reason:'Open the connected '+device+' card in its own '+device+' window. The device list does not contain profile controls.'};
    matching[0].click();
    for(let attempt=0;attempt<40;attempt++) {
      await wait(200);
      if(await stableReady())return {ok:true,opened:true};
    }
    return {ok:false,reason:'IPI is opening the '+device+' controls. Check that window if initialization does not finish.'};
  })()`);
  const result = work.finally(()=>{ if(preparing.get(webContents)===result)preparing.delete(webContents); });
  preparing.set(webContents,result);
  return result;
}

function initializeDevicePage(webContents, device) {
  if (!webContents || webContents.isDestroyed()) return Promise.resolve({ok:false,reason:'The device window is closed.'});
  const existing=initializing.get(webContents);
  if(existing)return existing;
  const task=(async()=>{
    let attempts = 0;
    while(!webContents.isDestroyed()) {
      try {
        const result=await ensureDevicePage(webContents,device,{allowEntry:true});
        if(result.ok)return result;
        if(result.reason.startsWith('More than one'))return result;
      } catch {
        // Locale redirects and normal navigation can replace the execution context.
        // The next pass uses the current document instead of giving up permanently.
      }
      await new Promise(resolve=>setTimeout(resolve,++attempts < 6 ? 700 : 5000));
    }
    return {ok:false,reason:'The device window is closed.'};
  })();
  const result=task.finally(()=>{if(initializing.get(webContents)===result)initializing.delete(webContents)});
  initializing.set(webContents,result);
  return result;
}

module.exports = { ensureDevicePage, initializeDevicePage };
