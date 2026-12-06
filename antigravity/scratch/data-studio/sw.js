/* ==============================================
   DataStudio — Service Worker for PWA (sw.js)
   ============================================== */
const CACHE_NAME = 'datastudio-v5';
const ASSETS = [
  './',
  './index.html',
  './styles/main.css',
  './styles/sidebar.css',
  './styles/viz-panel.css',
  './styles/canvas.css',
  './styles/modals.css',
  './scripts/data.js',
  './scripts/db.js',
  './scripts/model.js',
  './scripts/transforms.js',
  './scripts/timeintel.js',
  './scripts/persistence.js',
  './scripts/storage.js',
  './scripts/charts.js',
  './scripts/canvas.js',
  './scripts/insights.js',
  './scripts/export.js',
  './scripts/vault.js',
  './scripts/auth.js',
  './scripts/rls.js',
  './scripts/collab.js',
  './scripts/embed-sdk.js',
  './scripts/app.js',
  // Feature modules split out of app.js - these MUST stay in the cache list or
  // the offline/PWA build boots with only the core and loses every feature.
  './scripts/app-filters.js',
  './scripts/app-measures.js',
  './scripts/app-visuals.js',
  './scripts/app-share.js',
  './scripts/app-auth.js',
  './scripts/app-data.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // Always try network first for APIs and dynamic content
  if (req.url.includes('/api/')) return;

  const isLocal = req.url.startsWith(self.location.origin);
  const isTrustedCdn = /^https:\/\/(cdn\.jsdelivr\.net|cdn\.sheetjs\.com)\//.test(req.url);
  if (!isLocal && !isTrustedCdn) return;

  event.respondWith(
    fetch(req).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => {
      return caches.match(req);
    })
  );
});
