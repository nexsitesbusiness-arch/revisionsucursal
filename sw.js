// Modo sin conexión: guarda la app y las librerías para poder contar sin internet.
const CACHE = 'revision-v47';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'mapa.js', 'mapa-worker.js', 'ar.js', 'gs1.js', 'importar.js', 'bitacora.js', 'desplegable.js', 'manifest.webmanifest', 'ejemplo-pedido.csv',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  // Fuentes incluidas (sin Google Fonts).
  'vendor/fuentes/roboto-latin.woff2', 'vendor/fuentes/roboto-mono-latin.woff2',
  // Lector de códigos (ZXing-C++ en WebAssembly): incluido para escanear sin internet.
  'vendor/zxing/zxing-reader.js', 'vendor/zxing/zxing_reader.wasm',
  // Librerías incluidas (vendor/LEEME.md): Excel y enlaces siempre; Word y PDF se guardan al usarlas por primera vez.
  'vendor/xlsx/xlsx.full.min.js', 'vendor/lz-string/lz-string.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // La API nunca se guarda en el equipo: datos siempre frescos y sin copias locales.
  if (url.origin === location.origin && url.pathname.includes('/api/')) return;
  if (url.origin === location.origin) {
    // Archivos propios: red primero (para recibir mejoras), caché si no hay conexión.
    e.respondWith(
      fetch(req).then((res) => {
        // Solo se guarda lo que llegó bien (una página de error no debe quedar como copia sin conexión).
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        // Si el servidor responde con error (500/503), se usa la copia guardada: así la app abre igual y se puede
        // contar sin conexión (conteo de contingencia).
        if (res.status >= 500) return caches.match(req, { ignoreSearch: true }).then((r) => r || (req.mode === 'navigate' ? caches.match('index.html') : null)).then((r) => r || res);
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
    );
  } else {
    // Librerías y fuentes: caché primero; lo nuevo se guarda para usarlo sin conexión.
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((res) => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
  }
});
