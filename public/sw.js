/* A4CHAND service worker — shows notifications posted by the page and
   handles notification clicks. (True push to a closed phone needs a push
   service + VAPID keys; see README — this covers open/background tabs.) */
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'notify') {
    self.registration.showNotification(d.title || 'A4CHAND', {
      body: d.body || '', icon: '/logo.svg', badge: '/logo.svg', tag: d.tag || 'a4chand',
    });
  }
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) if ('focus' in c) return c.focus();
      return self.clients.openWindow('/');
    })
  );
});
