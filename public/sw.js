/* A4CHAND v2 service worker — notifications from the page, notification clicks,
   and a push handler ready for when VAPID/FCM keys are configured.
   Today the app notifies via: (1) socket message while open/backgrounded,
   (2) 20s background polling when the tab is hidden. A FULLY closed phone
   needs a push service + keys — see README Known limits. */
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function show(d) {
  return self.registration.showNotification(d.title || 'A4CHAND', {
    body: d.body || '', icon: '/logo.svg', badge: '/logo.svg',
    tag: d.tag || 'a4chand', renotify: true, vibrate: [200, 100, 200],
    data: { url: d.url || '/' },
  });
}
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'notify') e.waitUntil(show(d));
});
// Web Push (fires only once a push service + VAPID keys are wired up)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(show({ title: d.title || 'A4CHAND', body: d.body || '', tag: d.tag, url: d.url }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) if ('focus' in c) return c.focus();
      return self.clients.openWindow(url);
    })
  );
});
