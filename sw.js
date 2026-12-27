// Service worker: precache the whole app, then serve everything cache-first (works offline, zero network on reloads).
// Bump automatically by `node stamp.js` (content hash) - never edit the VERSION line by hand.
const VERSION='chess-0d99f42393';
const CORE=['./','index.html','engine.js','app.js'];                 // install fails if any of these fail
const MORE=['ai.js','manifest.webmanifest','icon.svg','icon-192.png','icon-512.png','icon-maskable.png','apple-touch-icon.png'];
self.addEventListener('install',e=>{
  self.skipWaiting();
  e.waitUntil((async()=>{
    const c=await caches.open(VERSION);
    // First install: the page just downloaded these, so let the HTTP cache answer. Update: bypass it to get fresh files.
    const mode=(await caches.keys()).some(k=>k!==VERSION)?'reload':'default',add=u=>c.add(new Request(u,{cache:mode}));
    await Promise.all(CORE.map(add));
    await Promise.allSettled(MORE.map(add));
  })());
});
self.addEventListener('activate',e=>e.waitUntil(
  caches.keys().then(k=>Promise.all(k.filter(x=>x!==VERSION).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return;
  // Navigations fall back to the cached app shell (offline / unknown URL) - except kindle.html: it is not precached, and the
  // shell's `?kindle` redirect snippet would send it straight back to kindle.html in an endless loop. It goes to the network
  // (then the runtime cache below keeps it for offline use).
  e.respondWith(caches.match(r,{ignoreSearch:true}).then(h=>h||(r.mode==='navigate'&&!/\/kindle\.html$/.test(new URL(r.url).pathname)?caches.match('index.html'):0)||
    fetch(r).then(x=>{if(x.ok){const y=x.clone();caches.open(VERSION).then(c=>c.put(r,y)).catch(()=>{})}return x})));
});
