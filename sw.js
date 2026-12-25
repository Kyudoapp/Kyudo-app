const CACHE = 'kyudo-shell-v61';
const FILES = ['./', './index.html', './az.html', './pose.html', './manifest.webmanifest',
  './k2-192.png', './k2-512.png', './k2-maskable-512.png', './k2-apple-180.png', './k2-badge-72.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => caches.open(CACHE)).then(c => c.add(new Request('./chart.umd.min.js', { cache: 'reload' })).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'kyudo-media' && k !== 'kyudo-badge').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if(req.method !== 'GET') return;
  const url = new URL(req.url);
  if(url.origin !== self.location.origin) return;
  if(url.searchParams.has('probe')) return;
  const fresh = req.mode === 'navigate' || /\.(webmanifest|html)$/.test(url.pathname) || url.pathname.endsWith('/');
  if(fresh){
    const net = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then(r => {
      if(r && r.ok){ const c = r.clone(); caches.open(CACHE).then(ca => ca.put(req, c)); }
      return r;
    });
    e.respondWith((async () => {
      const saved = async () => (await caches.match(req, { ignoreSearch: true })) || (url.pathname.endsWith('/') ? await caches.match('./index.html') : undefined);
      // 電波が弱くて返事が来ないときは、4秒で保存してある画面を出す
      const slow = new Promise(res => setTimeout(() => res(null), 4000));
      let r = null; try{ r = await Promise.race([net, slow]); }catch(err){}
      if(r) return r;
      return (await saved()) || net;
    })());
    return;
  }
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => { if(r && r.ok) c.put(req, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
self.addEventListener('push', e => {
  let d = {};
  try{ d = e.data ? e.data.json() : {}; }catch(_){ d = { body: e.data ? e.data.text() : '' }; }
  const opt = { body: d.body || '', icon: 'k2-192.png', badge: 'k2-badge-72.png', data: { url: d.url || './' } };
  if(d.tag){ opt.tag = d.tag + '-' + Date.now(); }
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || '農工大弓道部', opt),
    bumpBadge(d.badge)
  ]));
});
async function bumpBadge(fromServer){
  try{
    const c = await caches.open('kyudo-badge');
    let n = 0;
    const r = await c.match('./__badge'); if(r) n = parseInt(await r.text(), 10) || 0;
    n = (typeof fromServer === 'number') ? Math.max(fromServer, n + 1) : n + 1;
    n = Math.min(99, n);
    await c.put('./__badge', new Response(String(n)));
    if(self.navigator && 'setAppBadge' in self.navigator) await self.navigator.setAppBadge(n);
  }catch(e){}
}
self.addEventListener('message', e => {
  const m = e.data;
  if(!m || m.kyudo !== 1 || m.type !== 'badge') return;
  const n = Math.max(0, Math.min(99, +m.count || 0));
  e.waitUntil((async () => {
    try{
      const c = await caches.open('kyudo-badge');
      await c.put('./__badge', new Response(String(n)));
      if(self.navigator && 'setAppBadge' in self.navigator){
        if(n > 0) await self.navigator.setAppBadge(n); else await self.navigator.clearAppBadge();
      }
    }catch(err){}
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for(const c of list){ if(c.url.indexOf(self.registration.scope) === 0 && 'focus' in c) return c.focus(); }
    return self.clients.openWindow(url);
  }));
});

function kvGet(db, k){ return new Promise(res => { try{ const r = db.transaction('kv', 'readonly').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }catch(e){ res(null); } }); }
function kvDel(db, k){ return new Promise(res => { try{ const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = () => res(); tx.onerror = () => res(); }catch(e){ res(); } }); }
function openKv(){ return new Promise((res, rej) => { const r = indexedDB.open('kyudo-app', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function flushPending(){
  const db = await openKv();
  const raw = await kvGet(db, 'kudo_pending'), tok = await kvGet(db, '_session'), url = await kvGet(db, '_appurl');
  if(!raw || !tok || !url) return;
  const p = JSON.parse(raw);
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ fn: 'save', token: tok, data: JSON.stringify(p.delta) }), redirect: 'follow' });
  const j = await r.json();
  if(!j || j.ok === false) throw new Error('not saved');
  if((await kvGet(db, 'kudo_pending')) === raw) await kvDel(db, 'kudo_pending');
}
self.addEventListener('sync', e => { if(e.tag === 'kyudo-sync') e.waitUntil(flushPending()); });
