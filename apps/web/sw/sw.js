/* Final Submit service worker: the app shell only. Hand-written, no Workbox.
 *
 *   - Cache "fs-shell-<git SHA>" holds index.html and every hashed asset of
 *     this build (the list is stamped in at build time).
 *   - Pages: network first, but after 3 s (or on any failure) the cached
 *     index.html, so the app opens offline and on a dead connection.
 *   - Hashed assets: cache first (their names change when they change).
 *   - /api, /socket.io and /healthz: never touched, never cached.
 *   - A new version waits. The page asks before switching, and never while a
 *     Final Submit is in flight. Old caches are deleted on activate.
 */
const VERSION = __FS_VERSION__;
const CACHE = `fs-shell-${VERSION}`;
const SHELL = __FS_SHELL__;
const NAV_TIMEOUT_MS = 3000;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('fs-shell-') && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const type = event.data && event.data.type;
  if (type === 'SKIP_WAITING') self.skipWaiting();
  if (type === 'VERSION' && event.ports[0]) event.ports[0].postMessage({ cache: CACHE });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  if (p.startsWith('/api/') || p.startsWith('/socket.io/') || p === '/healthz') return;
  if (req.mode === 'navigate') {
    event.respondWith(page(req));
    return;
  }
  if (p.startsWith('/assets/') || SHELL.includes(p)) event.respondWith(cacheFirst(req));
});

async function page(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), NAV_TIMEOUT_MS)),
    ]);
    // A 502 from Cloudflare means "origin unreachable": the shell is better.
    if (res.status < 500) return res;
    return (await cache.match('/index.html')) || res;
  } catch {
    return (await cache.match('/index.html')) || Response.error();
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await cache.put(req, res.clone());
  return res;
}
