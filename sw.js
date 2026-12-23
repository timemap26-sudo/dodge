// 大檔（模型、wasm）快取優先；其餘網路優先，離線時用快取
const VENDOR = 'dodge-vendor-1', APP = 'dodge-app-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('dodge-') && k !== VENDOR && k !== APP) await caches.delete(k);
  await clients.claim();
})()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const vendor = u.pathname.includes('/vendor/');
  e.respondWith((async () => {
    const c = await caches.open(vendor ? VENDOR : APP);
    if (vendor) { const hit = await c.match(e.request); if (hit) return hit; }
    try {
      const r = await fetch(e.request);
      if (r.status === 200) e.waitUntil(c.put(e.request, r.clone()).catch(() => {}));
      return r;
    } catch (err) { const hit = await c.match(e.request, { ignoreSearch: true }); if (hit) return hit; throw err; }
  })());
});
