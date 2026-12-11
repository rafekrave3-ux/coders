// Coders (كودرز) — service worker. Installable app shell only.
//
// Rules (keep them — the security audit depends on some of them):
//  - NEVER cache /api/* data — every API call (feed, auth, session,
//    images) is network-only. Auth rides on the HttpOnly cookie, which
//    same-origin fetches send automatically; the worker never touches
//    credentials. (Only the public immutable mascot/PWA icons served
//    under /api/ get a network-first cache fallback — see STATIC_API.)
//  - Navigations are network-first; when the network fails the user gets
//    the offline page (never a stale authenticated page).
//  - Static app-shell files (html/css/js/manifest/icons) are cache-first
//    and versioned: bump CACHE when the shell files change (see
//    public/index.html ?v= query strings).
//  - A new worker activates promptly (skipWaiting + clients.claim) so
//    updates reach users on their next visit without a manual refresh.
var CACHE = 'coders-pwa-v5';
var SHELL = [
  '/',
 '/offline.html', '/manifest.json',
  '/style.css?v=26', '/app.js?v=32', '/assets.js?v=2', '/i18n.js?v=18',
  '/api/icon-192.png', '/api/icon-512.png', '/api/icon-512-maskable.png',
  '/api/apple-touch-icon.png', '/api/mascot.png', '/api/favicon.ico'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (url) {
        return cache.add(url).catch(function () { /* one missing file must not fail install */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isApi(url) { return url.pathname.indexOf('/api/') === 0; }
// Public immutable files served under /api/ for routing reasons (the
// mascot + PWA icons) — the only /api/ paths the worker ever caches.
var STATIC_API = ['/api/mascot.png', '/api/favicon.ico', '/api/icon-192.png', '/api/icon-512.png', '/api/icon-512-maskable.png', '/api/apple-touch-icon.png'];
function isStaticAsset(url) {
  // Same-origin app-shell files only: never anything under /api/.
  return !isApi(url) && /\.(css|js|json|html|png|webp|svg|ico|woff2?)$/.test(url.pathname);
}

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; // third-party: leave alone
  // API data + auth-gated content: network-only, never cached, never faked.
  // Exception: the public static icons served under /api/ (mascot, PWA
  // icons) are immutable files — network-first with a cache fallback so
  // the offline page can still show the mascot. They carry no user data.
  if (isApi(url)) {
    if (STATIC_API.indexOf(url.pathname) !== -1) {
      event.respondWith(fetch(event.request).catch(function () { return caches.match(event.request); }));
    }
    return;
  }
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(function () {
        return caches.match('/offline.html');
      })
    );
    return;
  }
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.match(event.request).then(function (hit) {
        if (hit) return hit;
        return fetch(event.request).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
          }
          return res;
        });
      })
    );
  }
});
