// Minimal offline shell. It never touches /api: patient data must not be cached by the browser's service worker.
const CACHE = 'turnoflow-shell-v1';
self.addEventListener('install', (event) => { event.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/icon.svg'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz' || url.pathname === '/readyz') return;
  event.respondWith(fetch(event.request).then((res) => {
    if (res.ok && (event.request.mode === 'navigate' || url.pathname.startsWith('/assets/'))) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(event.request, copy)); }
    return res;
  }).catch(() => caches.match(event.request).then((hit) => hit ?? caches.match('/'))));
});
