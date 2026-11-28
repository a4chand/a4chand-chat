/* A4CHAND v3.1 service worker — notifications with inline Reply + Mark as read,
   notification clicks, and a push handler ready for when VAPID/FCM keys are
   configured. A FULLY closed phone still needs a push service + keys —
   see README Known limits. */
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function show(d) {
  const chatId = d.chatId || (d.data && d.data.chatId) || null;
  return self.registration.showNotification(d.title || 'A4CHAND', {
    body: d.body || '', icon: '/logo.svg', badge: '/logo.svg',
    tag: d.tag || chatId || 'a4chand', renotify: true, vibrate: [200, 100, 200],
    data: { url: d.url || '/', chatId },
    // WhatsApp-style actions, shown right on the notification.
    actions: chatId
      ? [{ action: 'reply', title: '↩️ Reply', type: 'text', placeholder: 'Type a reply…' },
         { action: 'mark-read', title: '✅ Mark as read' }]
      : [],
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
  e.waitUntil(show({ title: d.title || 'A4CHAND', body: d.body || '', tag: d.tag, url: d.url, chatId: d.chatId }));
});
function postToClients(msg) {
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
    clients.forEach((c) => { try { c.postMessage(msg); } catch (e) {} });
    return clients;
  });
}
self.addEventListener('notificationclick', (e) => {
  const chatId = (e.notification.data && e.notification.data.chatId) || null;
  const action = e.action;
  if (action === 'mark-read' && chatId) {
    // Marking read marks the sender's ticks blue (seen) — same as opening the chat.
    e.notification.close();
    e.waitUntil(postToClients({ type: 'a4chand-mark-read', chatId }));
    return;
  }
  if (action === 'reply' && chatId) {
    e.notification.close();
    const text = (e.reply || '').trim();
    if (text) e.waitUntil(postToClients({ type: 'a4chand-reply', chatId, text }));
    return;
  }
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
      for (const c of clients) {
        if ('focus' in c) {
          c.focus();
          if (chatId) c.postMessage({ type: 'a4chand-open-chat', chatId });
          return;
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
