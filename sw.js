// Service worker: precache every app + vendor file in a versioned cache, serve cache-first.
// Keep VERSION in sync with js/version.js; tests check that every shipped file is listed in FILES.
const VERSION = '0.5.0';
const CACHE = 'folio-' + VERSION;
// lab/ (phase-0 risk tests) is deliberately not precached: it works online only.
const FILES = [
  './',
  'index.html',
  'manifest.json',
  'css/app.css',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/apple-touch-icon-167.png',
  'icons/apple-touch-icon-152.png',
  'icons/apple-touch-icon-120.png',
  'icons/icon-maskable-192.png',
  'icons/icon-maskable-512.png',
  'icons/favicon-32.png',
  'js/version.js',
  'js/app.js',
  'js/db.js',
  'js/ui.js',
  'js/theme.js',
  'js/store.js',
  'js/store-worker.js',
  'js/import.js',
  'js/audio-engine.js',
  'js/furthest.js',
  'js/note-sheet.js',
  'js/export.js',
  'js/backup.js',
  'js/gestures.js',
  'js/epub-foliate.js',
  'js/screens/library.js',
  'js/screens/reader.js',
  'js/screens/player.js',
  'js/screens/notes.js',
  'js/screens/settings.js',
  'js/screens/mini-player.js',
  'vendor/foliate-js/view.js',
  'vendor/foliate-js/epub.js',
  'vendor/foliate-js/epubcfi.js',
  'vendor/foliate-js/progress.js',
  'vendor/foliate-js/overlayer.js',
  'vendor/foliate-js/text-walker.js',
  'vendor/foliate-js/paginator.js',
  'vendor/foliate-js/fixed-layout.js',
  'vendor/foliate-js/vendor/zip.js',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: 'reload' bypasses the HTTP cache so a new version gets fresh files.
    await cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
    // no skipWaiting here: an update waits until the user taps "Pārlādēt" (message below);
    // the very first install activates right away anyway.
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
    // ignoreSearch so pages with ?backend=… still hit the cache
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
  if (event.data === 'skipWaiting') self.skipWaiting();
  if (event.data === 'version') event.source?.postMessage({ version: VERSION, cache: CACHE });
});
