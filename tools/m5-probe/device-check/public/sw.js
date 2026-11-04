// Service worker for the device check: shows the push and tells the server it arrived.
// The notification text comes only from the fixed payload the server sends.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' ? data.title : 'Device Check';
  const body = typeof data.body === 'string' ? data.body : '';
  const id = typeof data.id === 'string' ? data.id : '';
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, { body, tag: id || undefined, icon: '/icon-192.png' });
      try {
        // Which context received it is not knowable here; the page records the context it was in.
        await fetch('/api/push/received', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, context: 'unknown' }),
        });
      } catch {
        /* offline: the manual observation buttons still work */
      }
      for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage({ type: 'push', id });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
