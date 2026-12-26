'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const KINDS = ['keyboard','mouse'];
const LIMIT = 150 * 1024 * 1024;
const FILE_LIMIT = 16 * 1024 * 1024;

function eligible(request) {
  if(request.method!=='GET')return false;
  if(request.initiatorOrigin && request.initiatorOrigin!=='https://qbz.ipigame.cn')return false;
  const url=new URL(request.url);
  if(url.protocol!=='https:' || /(?:token|authorization|access_token)/i.test(url.search))return false;
  if(/\.(?:exe|zip|bin|hex|mp3|wav|ogg|mp4)(?:$|\?)/i.test(url.pathname))return false;
  if(url.hostname==='qbz.ipigame.cn')return !/\/(?:api|download|firmware|upload|account|member|auth)\//i.test(url.pathname) &&
    (/^\/(?:en-us|zh-cn|keyboard|mouse|compx)(?:\/|$)/.test(url.pathname) || /\.(?:js|mjs|css|json|wasm|woff2?|ttf|svg|png|webp|jpe?g|ico)$/.test(url.pathname));
  if(url.hostname==='oss.hubx.pro')return /\.(?:png|webp|svg|jpe?g|woff2?|ttf|css|js)$/i.test(url.pathname);
  if(url.hostname!=='api.hubx.pro' || /(?:firmware|profile|member|user|auth|token|community|macro|upload|download)/i.test(url.pathname))return false;
  return /^\/v1\/(?:device|site|layout|keyboard|mouse|dpi|key)\//.test(url.pathname) || url.pathname==='/v1/platform/domains/identify';
}

function cacheKey(request) {
  return request.url+'\n'+(request.headers.get('x-tenant-id')||'')+'\n'+(request.headers.get('accept-language')||'');
}

function cleanHeaders(headers) {
  const result=new Headers(headers);
  for(const name of ['content-length','content-encoding','transfer-encoding','set-cookie'])result.delete(name);
  return result;
}

function dependencies(text, base) {
  const found=new Set();
  // Follow actual ES imports and Vite dependency tables. Arbitrary strings in
  // vendor bundles include example URLs (such as /assets/theme.css) that are
  // not resources used by the app and must not invalidate a good snapshot.
  const refs=[];
  for(const expression of [
    /\b(?:from|import)\s*["']([^"'\s]+\.(?:m?js|css)(?:\?[^"'\s]*)?)["']/g,
    /\bimport\s*\(\s*["']([^"'\s]+\.(?:m?js|css)(?:\?[^"'\s]*)?)["']/g,
    /["'](assets\/[^"'\s]+\.(?:m?js|css))["']/g,
    /["']((?:\.{1,2}\/|\/)[^"'\s]*-[A-Za-z0-9_-]{6,}\.(?:m?js|css))["']/g
  ])for(const match of text.matchAll(expression))refs.push(match[1]);
  if(/\.css(?:\?|$)/.test(base))for(const match of text.matchAll(/url\(\s*["']?([^\s"')]+)["']?\s*\)/g))refs.push(match[1]);
  for(let ref of refs) {
    try {
      if(ref.startsWith('assets/'))ref=new URL(base).pathname.replace(/assets\/.*$/,'')+ref;
      const url=new URL(ref,base);
      if(eligible(new Request(url.href)))found.add(url.href);
    }catch{ /* Ignore template placeholders and data URLs. */ }
  }
  return [...found];
}

class OfflineBackup {
  constructor({ directory, onChange=()=>{}, onFallback=()=>{}, transport, timeoutMs=6000, settleMs=1200 }) {
    this.directory=directory;this.onChange=onChange;this.onFallback=onFallback;
    this.transport=transport;this.timeoutMs=timeoutMs;this.settleMs=settleMs;
    this.sessions=new Map();this.installed=new Set();this.states=new Map();this.verified=new Map();
    try { this.enabled=JSON.parse(fs.readFileSync(path.join(directory,'settings.json'),'utf8')).enabled===true; }catch{this.enabled=false;}
    for(const kind of KINDS)this.states.set(kind,{kind,mode:'live',generation:null,candidate:null,current:this.readManifest(kind,'current.json'),previous:this.readManifest(kind,'previous.json')});
  }
  folder(kind) { if(!KINDS.includes(kind))throw new Error('Unknown device');return path.join(this.directory,kind); }
  readManifest(kind,name) {
    try {
      const manifest=JSON.parse(fs.readFileSync(path.join(this.folder(kind),name),'utf8'));
      if(manifest.format!==1 || !Array.isArray(manifest.entries) || !manifest.entries.length || manifest.entries.length>3000)return null;
      if(manifest.entries.some(entry=>!/^[a-f0-9]{64}$/.test(entry.hash)||!Number.isSafeInteger(entry.size)||entry.size<0||entry.size>FILE_LIMIT))return null;
      if(manifest.entries.some(entry=>typeof entry.key!=='string' || entry.key.length>10000 || !eligible(new Request(entry.url)) || !Array.isArray(entry.headers)))return null;
      return manifest;
    }catch{return null;}
  }
  status() {
    return {enabled:this.enabled,devices:[...this.states.values()].map(state=>({kind:state.kind,mode:state.mode,
      savedAt:state.current?.savedAt||null,resources:state.current?.entries.length||0,
      preparing:Boolean(state.candidate && !state.candidate.failed && !state.candidate.committed),
      error:state.candidate?.failed||null}))};
  }
  notify() { this.onChange(this.status()); }
  attach(session,kind) {
    this.sessions.set(kind,session);
    if(this.enabled && !this.installed.has(kind)) {
      session.protocol.handle('https',request=>this.handle(kind,request));this.installed.add(kind);
    }
  }
  async setEnabled(enabled) {
    this.enabled=enabled===true;
    await fsp.mkdir(this.directory,{recursive:true});
    await fsp.writeFile(path.join(this.directory,'settings.json'),JSON.stringify({enabled:this.enabled}));
    for(const [kind,session] of this.sessions) {
      if(this.enabled)this.attach(session,kind);
      else if(this.installed.has(kind)) { session.protocol.unhandle('https');this.installed.delete(kind); }
    }
    if(!this.enabled) {
      for(const state of this.states.values()) {if(state.candidate)state.candidate.canceled=true;clearTimeout(state.timer);state.candidate=null;}
      for(const kind of KINDS)await this.collect(kind);
    }
    this.notify();return this.status();
  }
  beginLoad(kind,{fallback=false}={}) {
    const state=this.states.get(kind);
    if(fallback && state.generation)return;
    if(state.candidate)state.candidate.canceled=true;
    clearTimeout(state.timer);state.mode='live';state.generation=null;
    state.candidate=this.enabled?{id:randomUUID(),entries:new Map(),seen:new Set(),queue:[],active:0,pending:0,ready:false,failed:null,canceled:false,committed:false,total:0}:null;
    this.notify();
  }
  async network(kind,request) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),this.timeoutMs);
    try {
      const session=this.sessions.get(kind);
      const headers=new Headers(request.headers);
      // Protected browser headers are not all copied into GlobalRequest.headers.
      // Electron supplies the authentic initiator separately; preserve it when
      // forwarding to IPI's origin-based tenant-identification API.
      if(!headers.has('origin') && request.initiatorOrigin)headers.set('origin',request.initiatorOrigin);
      if(eligible(request)) {
        for(const name of ['if-none-match','if-modified-since','range'])headers.delete(name);
      }
      const outgoing=new Request(request,{headers});
      const signal=AbortSignal.any([controller.signal,request.signal]);
      return await (this.transport?this.transport(kind,outgoing,signal):session.fetch(outgoing,{bypassCustomProtocolHandlers:true,signal,cache:'no-store'}));
    } finally {clearTimeout(timer);}
  }
  async handle(kind,request) {
    const state=this.states.get(kind);
    if(!this.enabled || !eligible(request))return this.network(kind,request);
    if(state.mode==='offline')return this.cached(state.generation,kind,request);
    const candidate=state.candidate;
    try {
      const response=await this.network(kind,request);
      const type=response.headers.get('content-type')||'';
      const badScript=/\.(?:m?js|css)$/.test(new URL(request.url).pathname) && /text\/html/.test(type);
      if((response.status>=400 && ![401,403,429].includes(response.status)) || badScript)throw new Error('IPI resource unavailable');
      if(!response.ok) {if(candidate)candidate.failed='IPI refused a required resource. The previous backup is unchanged.';this.notify();return response;}
      if(/text\/html/i.test(type) && response.body) {
        // HTML shells are small. Finish and validate them before navigating;
        // Chromium cannot reliably replace a custom document stream that has
        // already delivered half a page and then fails. Assets remain streamed.
        const reader=response.body.getReader(),chunks=[];let size=0;
        try {
          while(true) {
            let timer;
            const part=await Promise.race([reader.read(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('IPI document stalled')),this.timeoutMs)})]).finally(()=>clearTimeout(timer));
            if(part.done)break;
            size+=part.value.byteLength;if(size>FILE_LIMIT)throw new Error('IPI document exceeds the backup limit');chunks.push(part.value);
          }
        }catch(error){await reader.cancel().catch(()=>{});throw error;}
        const html=Buffer.concat(chunks,size);
        if(/^\/(?:en-us|zh-cn)(?:\/devices)?\/?$/.test(new URL(request.url).pathname) && !/<script\b/i.test(html.toString('utf8')))throw new Error('IPI returned a maintenance page');
        return this.capture(kind,request,new Response(html,{status:response.status,headers:cleanHeaders(response.headers)}),candidate);
      }
      return await this.capture(kind,request,response,candidate);
    } catch(error) {
      if(request.signal?.aborted)throw error;
      if(candidate)candidate.failed='The live load did not finish. The previous backup is unchanged.';
      const backup=await this.validBackup(kind);
      if(!backup) {this.notify();throw error;}
      const entry=backup.entries.find(entry=>entry.key===cacheKey(request));
      const entryPage=/^\/(?:en-us|zh-cn)(?:\/devices)?\/?$/.test(new URL(request.url).pathname);
      if(entryPage && entry) {state.mode='offline';state.generation=backup;this.notify();return this.cached(backup,kind,request);}
      if(state.mode!=='offline') {state.mode='offline';state.generation=backup;this.notify();this.onFallback(kind);}
      // Reload the entire known-good document. Never mix a new HTML shell with
      // old chunks from another release, even if an individual URL happens to match.
      return new Response('Restoring the saved IPI configurator.',{status:503,headers:{'content-type':'text/plain'}});
    }
  }
  async capture(kind,request,response,candidate,priming=false) {
    if(!candidate || candidate.canceled || candidate.failed || !response.body)return response;
    if(Number(response.headers.get('content-length'))>FILE_LIMIT) {candidate.failed='A resource exceeds the offline backup limit.';return response;}
    const folder=this.folder(kind);await fsp.mkdir(folder,{recursive:true});
    const temp=path.join(folder,randomUUID()+'.tmp');const file=await fsp.open(temp,'wx');
    const reader=response.body.getReader(),hash=createHash('sha256');let size=0,storing=true,finished=false;
    candidate.pending++;
    const finish=async success=>{
      if(finished)return;finished=true;
      try {
        await file.close();
        if(success && storing && !candidate.canceled) {
          const digest=hash.digest('hex'),destination=path.join(folder,digest);
          try{await fsp.rename(temp,destination)}catch(error){if(!fs.existsSync(destination))throw error;await fsp.unlink(temp).catch(()=>{})}
          const key=cacheKey(request),old=candidate.entries.get(key);
          if(new URL(request.url).hostname==='api.hubx.pro') {
            try {
              const payload=JSON.parse(await fsp.readFile(destination,'utf8'));
              if(payload?.error || (typeof payload?.status==='number' && ![0,200].includes(payload.status)) || (typeof payload?.code==='number' && ![0,200].includes(payload.code)))candidate.failed='IPI returned an error instead of device metadata.';
            }catch{candidate.failed='IPI returned invalid device metadata.';}
            if(candidate.failed && !priming)void this.failedStream(kind,candidate);
          }
          if(/text\/html/i.test(response.headers.get('content-type')||'') && /^\/(?:en-us|zh-cn)(?:\/devices)?\/?$/.test(new URL(request.url).pathname)) {
            const html=await fsp.readFile(destination,'utf8');
            if(!/<script\b/i.test(html)) {candidate.failed='IPI returned a maintenance page instead of its configurator.';if(!priming)void this.failedStream(kind,candidate);}
          }
          candidate.total+=size-(old?.size||0);
          if(candidate.total>LIMIT)candidate.failed='The offline backup size limit was reached.';
          candidate.entries.set(key,{key,url:request.url,hash:digest,size,status:response.status,headers:[...cleanHeaders(response.headers)]});
          if(!old || old.hash!==digest) {candidate.committed=false;candidate.revision=(candidate.revision||0)+1;}
          if(!candidate.failed && /(?:javascript|text\/css)/i.test(response.headers.get('content-type')||'')) {
            const text=await fsp.readFile(destination,'utf8');
            for(const url of dependencies(text,request.url))if(!candidate.seen.has(url)) {candidate.seen.add(url);candidate.queue.push(url);}
            this.prime(kind,candidate);
          }
        }else await fsp.unlink(temp).catch(()=>{});
      }catch(error){candidate.failed='Could not save an offline resource: '+error.message;}
      finally {candidate.pending--;this.schedule(kind,candidate);}
    };
    const body=new ReadableStream({
      pull:async controller=>{
        try {
          let timeout;
          const {done,value}=await Promise.race([reader.read(),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('IPI response stalled')),12000)})]).finally(()=>clearTimeout(timeout));
          if(done) {await finish(true);controller.close();return;}
          size+=value.byteLength;
          if(storing && (size>FILE_LIMIT || candidate.canceled)) {storing=false;if(!candidate.canceled)candidate.failed='A resource exceeds the offline backup limit.';}
          if(storing) {hash.update(value);await file.write(value);}
          controller.enqueue(value);
        }catch(error){
          await reader.cancel().catch(()=>{});await finish(false);
          if(!candidate.canceled) {candidate.failed='The live response was interrupted. The previous backup is unchanged.';if(!priming)void this.failedStream(kind,candidate);}
          controller.error(error);
        }
      },
      cancel:async()=>{await reader.cancel().catch(()=>{});await finish(false);}
    });
    return new Response(body,{status:response.status,statusText:response.statusText,headers:cleanHeaders(response.headers)});
  }
  prime(kind,candidate) {
    while(candidate.active<2 && candidate.queue.length && !candidate.canceled && !candidate.failed) {
      const url=candidate.queue.shift();
      if(candidate.entries.size>2500) {candidate.failed='Too many offline resources.';break;}
      if([...candidate.entries.values()].some(entry=>entry.url===url))continue;
      candidate.active++;
      void (async()=>{
        try {
          const request=new Request(url),response=await this.network(kind,request);
          if(!response.ok)throw new Error('Asset not available');
          const saved=await this.capture(kind,request,response,candidate,true);
          if(saved.body)for await(const chunk of saved.body) { /* Stream to disk without accumulating another copy in RAM. */ }
        }catch{candidate.failed='Not all configurator assets were available. The previous backup is unchanged.';candidate.failedURL=url;}
        finally {candidate.active--;this.prime(kind,candidate);this.schedule(kind,candidate);}
      })();
    }
  }
  markReady(kind) { const state=this.states.get(kind);if(state?.mode==='live' && state.candidate){state.candidate.ready=true;this.schedule(kind,state.candidate);} }
  schedule(kind,candidate) {
    const state=this.states.get(kind);if(state.candidate!==candidate || candidate.canceled)return;
    clearTimeout(state.timer);
    state.timer=setTimeout(()=>void this.commit(kind,candidate),this.settleMs);
  }
  async commit(kind,candidate) {
    const state=this.states.get(kind);
    if(!this.enabled || state.candidate!==candidate || candidate.canceled || candidate.committed)return;
    if(state.committing) {this.schedule(kind,candidate);return;}
    if(candidate.failed) {this.notify();return;}
    if(!candidate.ready || candidate.pending || candidate.active || candidate.queue.length)return;
    const entries=[...candidate.entries.values()];
    if(!entries.some(entry=>/^\/(?:en-us|zh-cn)\/devices\/?$/.test(new URL(entry.url).pathname)))return;
    const manifest={format:1,id:candidate.id,savedAt:new Date().toISOString(),entries};
    const revision=candidate.revision||0;
    const folder=this.folder(kind);state.committing=true;
    try {
      await fsp.mkdir(folder,{recursive:true});
      const temp=path.join(folder,'current.json.tmp');
      await fsp.writeFile(temp,JSON.stringify(manifest));
      if(!this.enabled || candidate.canceled || state.candidate!==candidate) {await fsp.unlink(temp).catch(()=>{});return;}
      if(state.current && state.current.id!==manifest.id)await fsp.writeFile(path.join(folder,'previous.json'),JSON.stringify(state.current));
      if(!this.enabled || candidate.canceled || state.candidate!==candidate) {await fsp.unlink(temp).catch(()=>{});return;}
      await fsp.rename(temp,path.join(folder,'current.json'));
      if(state.current?.id!==manifest.id)state.previous=state.current;
      state.current=manifest;candidate.committed=(candidate.revision||0)===revision;this.notify();
      await this.collect(kind);
    }catch(error){candidate.failed='Could not finish saving the backup: '+error.message;this.notify();}
    finally {state.committing=false;if(!candidate.committed && !candidate.failed && !candidate.canceled)this.schedule(kind,candidate);}
  }
  async verify(kind,entry) {
    const file=path.join(this.folder(kind),entry.hash),stat=await fsp.stat(file);
    if(stat.size!==entry.size)throw new Error('Offline resource is incomplete');
    const stamp=stat.size+':'+stat.mtimeMs;
    if(this.verified.get(file)===stamp)return;
    const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
    if(hash.digest('hex')!==entry.hash)throw new Error('Offline resource failed its integrity check');
    this.verified.set(file,stamp);
  }
  async failedStream(kind,candidate) {
    const state=this.states.get(kind);
    if(state.candidate!==candidate || state.mode==='offline')return;
    const backup=await this.validBackup(kind);
    if(backup && !candidate.canceled && state.mode!=='offline') {state.mode='offline';state.generation=backup;this.onFallback(kind);}
    this.notify();
  }
  async recover(kind) {
    if(!this.enabled)return false;
    const state=this.states.get(kind);
    if(state.mode==='offline' && state.generation)return true;
    const backup=await this.validBackup(kind);
    if(!backup)return false;
    if(state.mode!=='offline') {state.mode='offline';state.generation=backup;this.notify();this.onFallback(kind);}
    return true;
  }
  async validBackup(kind) {
    const state=this.states.get(kind);
    for(const manifest of [state.current,state.previous]) {
      if(!manifest)continue;
      try {
        for(const entry of manifest.entries)await this.verify(kind,entry);
        if(manifest!==state.current)state.current=manifest;
        return manifest;
      }catch{ /* Try the earlier complete generation. */ }
    }
    return null;
  }
  async cached(manifest,kind,request) {
    const entry=manifest?.entries.find(entry=>entry.key===cacheKey(request)) || manifest?.entries.find(entry=>entry.url===request.url && !new URL(entry.url).hostname.startsWith('api.'));
    if(!entry)return new Response('This resource was not saved for offline use.',{status:503,headers:{'content-type':'text/plain'}});
    try {
      await this.verify(kind,entry);
      return new Response(Readable.toWeb(fs.createReadStream(path.join(this.folder(kind),entry.hash))),{status:entry.status,headers:entry.headers});
    }catch{return new Response('The saved resource is damaged. Reconnect to IPI to prepare a new backup.',{status:503});}
  }
  async collect(kind,clear=false) {
    const state=this.states.get(kind),folder=this.folder(kind);
    const keep=new Set(clear?[]:[...(state.current?.entries||[]),...(state.previous?.entries||[]),...(state.candidate?.entries.values()||[])].map(entry=>entry.hash));
    for(const name of await fsp.readdir(folder).catch(()=>[])) {
      // Delete only our own named blobs/manifests, never recurse through a path
      // derived from a URL or remove unrelated browser/user data.
      if((/^[a-f0-9]{64}$/.test(name) && !keep.has(name)) || (clear && ['current.json','previous.json','current.json.tmp'].includes(name)))await fsp.unlink(path.join(folder,name)).catch(()=>{});
    }
  }
  async clear() {
    await this.setEnabled(false);
    const deadline=Date.now()+15000;
    while([...this.states.values()].some(state=>state.committing)) {
      if(Date.now()>deadline)throw new Error('The backup disk operation is still finishing. Try deleting again shortly.');
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    for(const kind of KINDS) {const state=this.states.get(kind);state.current=null;state.previous=null;state.generation=null;await this.collect(kind,true);}
    this.notify();return this.status();
  }
  async close() {
    for(const state of this.states.values()){clearTimeout(state.timer);if(state.candidate)state.candidate.canceled=true;}
    for(const kind of this.installed)this.sessions.get(kind)?.protocol.unhandle('https');
    this.installed.clear();
    const deadline=Date.now()+3000;
    while([...this.states.values()].some(state=>state.committing) && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
  }
}

module.exports={OfflineBackup,eligible,dependencies};
