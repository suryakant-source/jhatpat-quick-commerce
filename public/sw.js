/* Jhatpat service worker: caches the app shell so it opens offline, and always goes to the network for /api. */
const VERSION = 'v4';
const CACHE = 'jhatpat-shell-' + VERSION;
const SHELL = [
  '/',
  '/styles.css',
  '/app.js',
  '/shared/kit.js',
  '/manifest.webmanifest',
  '/shared/icons.js',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/fonts/manrope-latin-wght-normal.woff2',
  '/fonts/manrope-latin-ext-wght-normal.woff2',
  '/fonts/noto-sans-oriya-oriya-400-normal.woff2',
  '/fonts/noto-sans-oriya-oriya-700-normal.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  // Drop every older shell cache so an update never serves stale files forever.
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('jhatpat-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The page can ask a waiting worker to take over right away.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function offlineFallback(request) {
  return caches.match(request)
    .then((hit) => hit || caches.match('/'))
    .then((hit) => hit || new Response('Offline. Internet wapas aane par dobara try karein.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    }));
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data always comes from the server

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        // Only cache good, same-origin answers so an error page never replaces the shell.
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => offlineFallback(event.request)),
  );
});
