// Web push handling, loaded into the app's service worker.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'Kitt', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Kitt';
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

// Quick capture: Android's share sheet posts here (see share_target in the manifest).
// The shared text and files are parked in a cache, then the app opens and picks them up.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.pathname !== '/share-target') return;
  event.respondWith(
    (async () => {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      try {
        const form = await event.request.formData();
        const cache = await caches.open('kitt-share');
        const files = form.getAll('files').filter((f) => f && typeof f === 'object' && 'size' in f);
        const meta = {
          title: String(form.get('title') || ''),
          text: String(form.get('text') || ''),
          url: String(form.get('url') || ''),
          files: files.map((f, i) => ({ key: `/share/${id}/${i}`, name: f.name || `shared-${i}`, type: f.type || '' })),
        };
        for (let i = 0; i < files.length; i++) {
          await cache.put(meta.files[i].key, new Response(files[i], { headers: { 'Content-Type': files[i].type || 'application/octet-stream' } }));
        }
        await cache.put(`/share/${id}/meta`, new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
      } catch {
        /* nothing usable was shared */
      }
      return Response.redirect(`/?share=${id}`, 303);
    })(),
  );
});
