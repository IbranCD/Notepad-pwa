const CACHE_NAME = 'notepad-pwa-v4';

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// External CDNs used by index.html so the app keeps full styling & fonts offline
const OFFLINE_CDN_HOSTS = new Set([
  'cdn.tailwindcss.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

/**
 * Install: Precache core app shell files using `{ cache: 'reload' }`
 * so the browser bypasses GitHub Pages' HTTP cache and fetches fresh copies.
 */
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(
        ASSETS_TO_CACHE.map(async (asset) => {
          try {
            const response = await fetch(new Request(asset, { cache: 'reload' }));
            if (response && response.ok) {
              await cache.put(asset, response);
            }
          } catch (err) {
            console.warn('[SW] Precache skipped for', asset, err);
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

/**
 * Activate: Delete older caches, disable navigation preload (so GitHub Pages'
 * 10-minute HTTP cache never bypasses our no-cache revalidation), and claim clients.
 */
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );

      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.disable();
        } catch (_) {}
      }

      await self.clients.claim();
    })()
  );
});

/**
 * Message: Allow the page to trigger activation of a waiting worker if needed.
 */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/**
 * Fetch:
 * 1. Allowlisted CDNs (Tailwind + Google Fonts): Stale-while-revalidate for full offline styling.
 * 2. Same-origin HTML / navigations: Network-first with `{ cache: 'no-cache' }` so newly
 *    uploaded index.html files appear automatically without bumping sw.js.
 * 3. Other same-origin static assets: Stale-while-revalidate.
 */
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // 1. Stale-while-revalidate for Tailwind CDN & Google Fonts (offline UI support)
  if (OFFLINE_CDN_HOSTS.has(url.hostname)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(event.request);
        const networkPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
              const copy = networkResponse.clone();
              event.waitUntil(
                caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy))
              );
            }
            return networkResponse;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }

        const networkResponse = await networkPromise;
        return networkResponse || new Response('', { status: 503, statusText: 'Offline' });
      })()
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  const isHtmlRequest =
    event.request.mode === 'navigate' ||
    event.request.destination === 'document' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html');

  // 2. Network-first for index.html (always revalidates ETag with GitHub Pages)
  if (isHtmlRequest) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(new Request(event.request.url, { cache: 'no-cache' }));
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const copy = networkResponse.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy))
            );
          }
          return networkResponse;
        } catch (_) {
          const canonical = await caches.match('./index.html');
          if (canonical) return canonical;
          const exact = await caches.match(event.request);
          if (exact) return exact;
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // 3. Stale-while-revalidate for icons, manifest, and other same-origin static files
  event.respondWith(
    (async () => {
      const cached = await caches.match(event.request);
      const networkPromise = fetch(new Request(event.request.url, { cache: 'no-cache' }))
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const copy = networkResponse.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy))
            );
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const networkResponse = await networkPromise;
      return networkResponse || new Response('Offline', { status: 503, statusText: 'Offline' });
    })()
  );
});
