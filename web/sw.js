const CACHE='supson-shell-workers-stage-v1';
const SHELL=['./','./index.html','./style.css','./app.js','./api.js','./local-drafts.js','./icons.js','./manifest.webmanifest','./icon.svg','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('supson-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/')||!u.href.startsWith(self.registration.scope)) return;
 if(e.request.mode==='navigate') {e.respondWith(fetch(e.request).catch(()=>caches.match('./index.html')));return;}
 if(!SHELL.some(asset=>new URL(asset,self.registration.scope).href===u.href))return;
 e.respondWith(fetch(e.request).catch(()=>caches.match(e.request)));
});
