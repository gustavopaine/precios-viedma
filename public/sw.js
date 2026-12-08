// Service worker de la PWA. El "shell" (HTML/CSS/JS/fuentes) se cachea para
// abrir rápido con mala señal adentro del súper. Los datos de /api/* NUNCA
// se cachean: mostrar un precio viejo como si fuera de hoy es peor que no
// mostrar nada.
//  - HTML, JS y CSS: red primero, caché solo si no hay red. Así, después
//    de una actualización, el HTML nuevo nunca convive con el JS viejo
//    (antes el JS salía de la caché y la app nueva se veía a medias).
//  - Fuentes e íconos (no cambian): caché primero.
const CACHE = 'precios-viedma-v14';
const SHELL = [
  '/', '/index.html', '/canasta', '/canasta.html', '/css/app.css', '/js/app.js', '/js/util.js', '/js/vecinos.js',
  '/js/online.js', '/js/canasta.js', '/js/tema.js', '/js/sw-register.js',
  '/manifest.json', '/icons/icon.svg',
  '/fonts/barlow-condensed-latin-500-normal.woff2', '/fonts/barlow-condensed-latin-600-normal.woff2', '/fonts/barlow-condensed-latin-700-normal.woff2',
  '/fonts/barlow-latin-400-normal.woff2', '/fonts/barlow-latin-500-normal.woff2', '/fonts/barlow-latin-600-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;

  const esCodigo = req.mode === 'navigate' || req.headers.get('accept')?.includes('text/html') || /\.(js|css|html|json)$/.test(url.pathname) || !/\.[a-z0-9]+$/i.test(url.pathname);
  if (esCodigo) {
    e.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) caches.open(CACHE).then((c) => c.put(req, r.clone()));
          return r;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match('/')))
    );
    return;
  }

  e.respondWith(
    caches.match(req).then((cacheada) => {
      const red = fetch(req)
        .then((r) => {
          if (r.ok) caches.open(CACHE).then((c) => c.put(req, r.clone()));
          return r;
        })
        .catch(() => cacheada);
      return cacheada || red;
    })
  );
});
