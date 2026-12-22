/* Kanon: cache only versioned shell assets. API calls bypass this worker. */
const CACHE = 'kanon-shell-v4';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.json',
  'icon.svg', 'icon-192.png', 'icon-512.png'
];
const assets = new Set(SHELL.map(path => new URL(path, self.registration.scope).href));

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map(path => new Request(path, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => /^kanon-shell-v\d+$/.test(key) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  url.search = '';
  if (!assets.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE).catch(() => null);
    let response;
    try {
      response = await fetch(req);
      if (response.ok && !response.redirected) {
        if (cache) await cache.put(url.href, response.clone()).catch(() => {});
        return response;
      }
      if (response.status < 500) return response;
    } catch (error) {
      if (!cache) throw error;
    }
    return (await cache?.match(url.href)) || response || new Response('Offline', { status: 503 });
  })());
});
