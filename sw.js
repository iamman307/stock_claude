// Network first with a complete offline copy: an update is never stuck behind an old
// cache, and what opens offline is always one consistent version of the app.
// Only the app's own files are cached; market-data requests are never stored.
const VERSION = '1.4.0';
const PREFIX = 'stock-claude-';
const CACHE = PREFIX + 'v' + VERSION;
// Exactly the URLs index.html asks for, version included.
const VERSIONED = ['./css/app.css', './js/core.js', './js/edit.js', './js/migrate.js', './js/storage.js', './js/market.js', './js/charts.js', './js/app.js'];
const ASSETS = ['./', './index.html', ...VERSIONED.map(path => path + '?v=' + VERSION), './manifest.webmanifest', './assets/icon.svg', './assets/icon-192.png', './assets/icon-512.png'];

self.addEventListener('install', event => {
  // 'reload' goes past the browser's HTTP cache (GitHub Pages caches for 10 minutes),
  // so a new version never stores the previous version's files.
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  // Other apps live on this origin too. Only this app's own old versions may go.
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req, { cache: 'no-cache' }).catch(() => offline(req)));
});

async function offline(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req) || (req.mode === 'navigate' ? await cache.match('./index.html') : null);
  return hit || Response.error();
}
