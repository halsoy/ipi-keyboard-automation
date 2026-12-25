'use strict';

// Use IPI's own menu handler; do not synthesize HID commands or profile data.
async function mouseProfileAction(webContents, target = null) {
  if (!webContents || webContents.isDestroyed()) {
    return target === null ? [] : { ok: false, reason: 'Open the Mouse window and connect the mouse first.' };
  }
  return webContents.executeJavaScript(`(async () => {
    const target = ${JSON.stringify(target)};
    const normalize = value => String(value || '').trim().replace(/\\s+/g, ' ').toLocaleLowerCase();
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const roots = () => {
      const result=[], seen=new Set();
      const visit=root=>{
        if(!root || seen.has(root)) return; seen.add(root);result.push(root);
        for(const element of root.querySelectorAll('*')) {
          if(element.shadowRoot)visit(element.shadowRoot);
          if(element.tagName==='IFRAME') {try{visit(element.contentDocument)}catch{}}
        }
      };visit(document);return result;
    };
    const rows = () => roots().flatMap(root=>[...root.querySelectorAll('.left-menu-bar .el-menu-item')]);
    const label = row => (row.querySelector('.profile-item__name')?.textContent || row.textContent || '').trim();
    if(target===null) return [...new Set(rows().map(label).filter(Boolean))];
    const awaitingConfirmation = () => roots().some(root=>[...root.querySelectorAll('.el-message-box')].some(box=>box.getBoundingClientRect().height>0));
    const loading = () => roots().some(root=>[...root.querySelectorAll('.el-loading-mask')].some(box=>box.getBoundingClientRect().height>0));
    const confirmation = {ok:false,reason:'IPI needs confirmation in the Mouse window before leaving the onboard profile. Complete that prompt manually; automation never answers it for you.'};
    if(awaitingConfirmation()) return confirmation;
    if(roots().some(root=>[...root.querySelectorAll('.main-layout main > .backdrop-blur')].some(box=>box.getBoundingClientRect().height>0))) {
      return {ok:false,reason:'The mouse is offline or sleeping. Wake it or reconnect it in the Mouse window.'};
    }
    const row = rows().find(row=>normalize(label(row))===normalize(target));
    if(!row) return {ok:false,reason:'Mouse profile not found: '+target+'. Connect the mouse in its own Mouse window and use the exact profile name.'};
    if(row.classList.contains('is-active') && !loading())return {ok:true,alreadyActive:true,profile:label(row)};
    if(!row.classList.contains('is-active'))row.click();
    for(let attempt=0;attempt<40;attempt++) {
      await wait(250);
      if(awaitingConfirmation())return confirmation;
      const active=rows().find(row=>row.classList.contains('is-active')&&normalize(label(row))===normalize(target));
      if(active && !loading()) {await wait(350);if(active.classList.contains('is-active') && !loading())return {ok:true,profile:label(active)};}
    }
    return {ok:false,reason:'IPI did not confirm the mouse profile change. Check the mouse connection.'};
  })()`);
}

const switchMouseProfile = (webContents, target) => mouseProfileAction(webContents, target);
const listMouseProfiles = webContents => mouseProfileAction(webContents);
module.exports = { switchMouseProfile, listMouseProfiles };
