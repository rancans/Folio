// Service worker: precache every app + vendor file in a versioned cache, serve cache-first.
// Keep VERSION in sync with js/version.js; tests check that every shipped file is listed in FILES.
const VERSION = '0.0.3-phase0';
const CACHE = 'folio-' + VERSION;
const FILES = [
  './',
  'index.html',
  'test-audio.html',
  'test-epub.html',
  'test-share.html',
  'test-info.html',
  'manifest.json',
  'css/app.css',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'js/version.js',
  'js/db.js',
  'js/ui.js',
  'js/store.js',
  'js/store-worker.js',
  'js/audio.js',
  'js/gestures.js',
  'js/epub-common.js',
  'js/epub-foliate.js',
  'js/epub-epubjs.js',
  'js/markdown.js',
  'js/share.js',
  'js/info.js',
  'vendor/foliate-js/view.js',
  'vendor/foliate-js/epub.js',
  'vendor/foliate-js/epubcfi.js',
  'vendor/foliate-js/progress.js',
  'vendor/foliate-js/overlayer.js',
  'vendor/foliate-js/text-walker.js',
  'vendor/foliate-js/paginator.js',
  'vendor/foliate-js/fixed-layout.js',
  'vendor/foliate-js/vendor/zip.js',
  'vendor/epubjs/epub.min.js',
  'vendor/jszip/jszip.min.js',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' bypasses the HTTP cache so a new version gets fresh files.
    await cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys())
      if (key.startsWith('folio-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // ignoreSearch so test-epub.html?engine=… and ?backend=… hit the cache
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch (e) {
      if (req.mode === 'navigate') {
        const fallback = await cache.match('index.html');
        if (fallback) return fallback;
      }
      throw e;
    }
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'version') event.source?.postMessage({ version: VERSION, cache: CACHE });
});
