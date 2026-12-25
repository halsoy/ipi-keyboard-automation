'use strict';

const preparing = new WeakMap();

// Open IPI's connected device card, using its normal router/controller handler.
// A USB connection on the device-list page alone does not mount profile controls.
function ensureDevicePage(webContents, requestedDevice) {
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
    const ready = () => roots().some(root=>root.querySelector(device==='keyboard'
      ? '[data-slot="profile-trigger"]' : '.left-menu-bar .el-menu-item'));
    if(ready())return {ok:true};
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
      if(ready())return {ok:true,opened:true};
    }
    return {ok:false,reason:'IPI is opening the '+device+' controls. Check that window if initialization does not finish.'};
  })()`);
  const result = work.finally(()=>{ if(preparing.get(webContents)===result)preparing.delete(webContents); });
  preparing.set(webContents,result);
  return result;
}

async function initializeDevicePage(webContents, device) {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (!webContents || webContents.isDestroyed()) return;
    const result = await ensureDevicePage(webContents, device);
    if (result.ok || result.reason.startsWith('More than one')) return result;
    await new Promise(resolve=>setTimeout(resolve, 700));
  }
}

module.exports = { ensureDevicePage, initializeDevicePage };
