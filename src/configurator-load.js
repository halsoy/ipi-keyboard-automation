'use strict';

// Electron can leave the original loadURL promise pending when a custom HTTPS
// response breaks mid-stream and a fallback navigation replaces it. Readiness
// follows the document that actually finishes, not that abandoned promise.
function loadConfigurator(window,url) {
  if(!window || window.isDestroyed())return Promise.resolve();
  return new Promise(resolve=>{
    const contents=window.webContents;
    let settled=false;
    const finish=()=>{
      if(settled)return;settled=true;
      contents.removeListener('did-finish-load',finish);contents.removeListener('destroyed',finish);
      resolve();
    };
    contents.once('did-finish-load',finish);contents.once('destroyed',finish);
    void window.loadURL(url).then(finish,error=>{console.warn('Configurator page load:',error.message);finish()});
  });
}

module.exports={loadConfigurator};
