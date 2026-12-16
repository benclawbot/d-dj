// Cache the instrument only, never user-selected audio or arbitrary requests.
// Use a new version when changing the app shell; existing mixing sessions keep
// their current worker until the last tab closes.
const CACHE = 'd-dj-shell-v19';
const ROOT = new URL('./',self.location.href);
const ASSETS = [
  'index.html', 'style.css', 'app.js', 'engine.js', 'playback-journal.js', 'audible-tap.js', 'library.js', 'analysis-worker.js', 'downbeat.js', 'bar-mapping.js', 'beat-timing.js',
  'playlist.json', 'manifest.webmanifest', 'icon-vinyl.svg', 'icon-vinyl-192.png', 'icon-vinyl-512.png',
  'type/DMSans.woff', 'type/DMMono_400Regular.woff2',
  'preparation.js', 'crates.js', 'crates.css', 'track-match.js', 'key-lock.js',
  'transition-lab.js', 'transition-lab.css', 'phrase-map.js', 'phrase-map.css', 'ddj-backup.js', 'ddj-backup.css',
  'flexible-grid.js', 'prepared-stems.js', 'prepared-stems.css', 'stem-source.js',
  'session-tap.js', 'session-encoder.js', 'vendor/lamejs.js'
];
const URLS = new Set(ASSETS.map(path=>new URL(path,ROOT).href));
self.addEventListener('install',event=>{
  // A new cache name alone does not invalidate the browser's HTTP cache.
  // Refresh all unversioned URLs together before the new worker can activate.
  const fresh=[...URLS].map(url=>new Request(url,{cache:'reload'}));
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(fresh)));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for (const name of await caches.keys()) {
      if (name.startsWith('d-dj-shell-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== ROOT.origin) return;
  if (url.pathname === ROOT.pathname) url.pathname += 'index.html';
  url.search = '';
  if (!URLS.has(url.href)) return;
  event.respondWith((async()=>{
    try {
      const res = await fetch(req);
      if (res.ok && !res.redirected) return res;
      return await caches.match(url.href,{cacheName:CACHE}) || res;
    } catch {
      return await caches.match(url.href,{cacheName:CACHE}) || Response.error();
    }
  })());
});
