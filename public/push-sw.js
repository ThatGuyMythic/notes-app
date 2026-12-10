// Web push handling, loaded into the app's service worker.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Notes', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Notes';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: data.id || undefined,
      data: { route: data.route || null, id: data.id || null },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { route, id } = event.notification.data || {};
  const url = new URL('/', self.location.origin);
  if (route) url.searchParams.set('open', JSON.stringify(route));
  if (id) url.searchParams.set('notification', id);
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of all) {
        if (new URL(c.url).origin === self.location.origin) {
          c.postMessage({ type: 'open-route', route, id });
          return c.focus();
        }
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});
