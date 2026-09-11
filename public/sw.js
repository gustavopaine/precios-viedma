// Service worker de la PWA (Fase 14). Cachea el "shell" de la app (HTML/CSS/
// JS) para que abra rápido con señal mala en el supermercado - los datos de
// precios (/api/*) NUNCA se cachean acá, siempre van a la red, porque
// mostrar un precio viejo como si fuera de hoy sería peor que no mostrar
// nada. Subir CACHE_VERSION cuando cambie el shell para invalidar el viejo.
const CACHE_VERSION = 'precios-viedma-v1';
const SHELL = [
  '/',
  '/index.html',
  '/canasta.html',
  '/style.css',
  '/app.js',
  '/dispositivo.js',
  '/canasta-page.js',
  '/manifest.json',
  '/icons/icon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_VERSION).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((nombres) => Promise.all(nombres.filter((n) => n !== CACHE_VERSION).map((n) => caches.delete(n))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // datos siempre frescos, nunca cacheados

  event.respondWith(
    caches.match(event.request).then((cacheada) => {
      const redFetch = fetch(event.request)
        .then((respuesta) => {
          if (respuesta.ok) caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, respuesta.clone()));
          return respuesta;
        })
        .catch(() => cacheada); // sin red y sin caché tampoco: deja que el error se propague solo

      return cacheada || redFetch;
    })
  );
});
