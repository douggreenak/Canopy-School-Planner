// Shows a saved copy of today's schedule when a page can't be loaded. Nothing
// else is cached: pages and data always come from the network.
// Bump CACHE when offline.html or offline.js changes.
const CACHE = 'canopy-offline-v1';
const FILES = ['/offline.html', '/offline.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    // Lets the browser start the page request while this worker is still waking up.
    await self.registration.navigationPreload?.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        return (await event.preloadResponse) || (await fetch(request));
      } catch {
        return (await caches.match('/offline.html')) || Response.error();
      }
    })());
  } else if (new URL(request.url).pathname === '/offline.js') {
    event.respondWith(fetch(request).catch(() => caches.match('/offline.js')));
  }
});

// Notifications sent by src/lib/notifications.ts.
self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? {};
  event.waitUntil(self.registration.showNotification(data.title || 'Canopy', {
    body: data.body,
    tag: data.tag,
    icon: '/icon-192.png',
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window' });
    for (const client of open) {
      if ('navigate' in client) return (await client.navigate(url))?.focus();
    }
    return self.clients.openWindow(url);
  })());
});
