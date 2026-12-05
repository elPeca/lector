// Guarda la app entera en el dispositivo para que funcione sin conexión.
const CACHE = 'lector-v4';
const FONTS = ['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb',
  'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb',
  'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'];
const ASSETS = [
  './', './index.html', './styles.css', './manifest.json', './icon-192.png', './icon-512.png',
  './js/app.js', './js/db.js', './js/formats.js', './js/reader.js', './js/curl.js',
  './vendor/foliate/epub.js', './vendor/foliate/epubcfi.js', './vendor/foliate/mobi.js', './vendor/foliate/fb2.js',
  './vendor/foliate/vendor/zip.js', './vendor/foliate/vendor/fflate.js',
  './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
  ...FONTS.map(f => './vendor/pdfjs/standard_fonts/' + f),
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(ASSETS.map(a => new Request(a, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('lector-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Primero lo guardado; las mejoras llegan al cambiar el número de versión de arriba.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c =>
    await c.match(req.mode === 'navigate' ? './index.html' : req) || fetch(req)));
});
