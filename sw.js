/* Guarda solo los archivos de la página (no datos). Primero intenta la red, para recibir siempre la última versión. */
const CACHE = 'enrutador-movil-v4';
const ARCHIVOS = ['vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', './', 'index.html', 'app.css', 'app.js', 'cumplimiento-motor.js', 'manifest.webmanifest', 'icono.svg', 'icono-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS))); self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;   // Supabase nunca se guarda
  e.respondWith(fetch(e.request).then(r => {
    const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); return r;
  }).catch(() => caches.match(e.request)));
});
