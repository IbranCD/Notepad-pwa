const CACHE_NAME = 'notepad-pwa-v5';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json'
];

const OPTIONAL_ASSETS = [
  './icon-192.png',
  './icon-512.png'
];

const OPTIONAL_FONT_HOSTS = new Set([
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);

const HTML_NETWORK_TIMEOUT_MS = 2500;

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      // Core app shell must precache cleanly before activating
      await Promise.all(
        CORE_ASSETS.map(async (asset) => {
          const response = await fetch(new Request(asset, { cache: 'reload' }));
          if (!response || !response.ok) {
            throw new Error(`Failed to precache core asset: ${asset}`);
          }
          await cache.put(asset, response);
        })
      );

      // Optional icons warn without blocking install
      await Promise.all(
        OPTIONAL_ASSETS.map(async (asset) => {
          try {
            const response = await fetch(new Request(asset, { cache: 'reload' }));
            if (response && response.ok) {
              await cache.put(asset, response);
            }
          } catch (err) {
            console.warn('[SW] Optional precache skipped for', asset, err);
          }
        })
      );

      await self.skipWaiting();
    })()
  );
});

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

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Optional Google Fonts: stale-while-revalidate (graceful fallback to system fonts offline)
  if (OPTIONAL_FONT_HOSTS.has(url.hostname)) {
    const bgUpdate = fetch(event.request)
      .then(async (networkResponse) => {
        if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, networkResponse.clone());
        }
        return networkResponse;
      })
      .catch(() => null);

    event.waitUntil(bgUpdate);
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return bgUpdate.then((res) => res || new Response('', { status: 503, statusText: 'Offline' }));
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  const isHtmlRequest =
    event.request.mode === 'navigate' ||
    event.request.destination === 'document' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html');

  // Network-first with 2.5s lie-fi timeout for HTML so updates pull automatically without hanging offline
  if (isHtmlRequest) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetchWithTimeout(
            new Request(event.request.url, { cache: 'no-cache' }),
            HTML_NETWORK_TIMEOUT_MS
          );
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const copy = networkResponse.clone();
            const cache = await caches.open(CACHE_NAME);
            await cache.put('./index.html', copy);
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

  // Same-origin static assets: stale-while-revalidate
  const bgAssetUpdate = fetch(new Request(event.request.url, { cache: 'no-cache' }))
    .then(async (networkResponse) => {
      if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(event.request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch(() => null);

  event.waitUntil(bgAssetUpdate);
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return bgAssetUpdate.then((res) => res || new Response('Offline', { status: 503, statusText: 'Offline' }));
    })
  );
});