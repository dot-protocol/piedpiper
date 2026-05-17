// piperchat v1.5 service worker — Web Push receiver.
// Body content is NEVER included in push payloads (messages are sealed-body
// end-to-end encrypted; only sender label + channel travel through the push).

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {}
  const title = data.title || 'Pied Piper';
  const body  = data.body  || 'new message';
  const options = {
    body,
    tag: data.channel || 'piper-msg',
    renotify: true,
    data,
    requireInteraction: false,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const channel = event.notification.data && event.notification.data.channel;
  const url = channel ? `/chat#${channel}` : '/chat';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // If a chat tab is already open, focus it and navigate.
      for (const client of clients) {
        if (client.url.includes('/chat')) {
          return client.focus().then(() => client.navigate ? client.navigate(url) : null);
        }
      }
      return self.clients.openWindow(url);
    })
  );
});

self.addEventListener('install', (event) => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
