// sw.js — fonctionnement hors ligne.
// Stratégie : on sert la copie en cache tout de suite, et on la met à jour en arrière-plan.
// Une nouvelle version de l'appli s'affiche donc au lancement suivant.
// Pense à changer CACHE à chaque mise en ligne d'une nouvelle version.

const CACHE = 'hmm-v6';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './model.js',
  './sync.js',
  './calendar.js',
  './colors.js',
  './data/club-colors.json',
  './vendor/fonts/oswald-latin-600-normal.woff2',
  './vendor/fonts/oswald-latin-700-normal.woff2',
  './config.js',
  './suivi.html',
  './suivi.js',
  './vendor/supabase.js',
  './vendor/qrcode.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
