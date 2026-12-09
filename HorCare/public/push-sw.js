// Notifications that arrive while HorCare is closed (or in the background).
//
// Loaded into the app's one service worker (VitePWA's sw.js, workbox.importScripts in vite.config.ts), so there is a
// single worker at the root scope: a second worker on its own scope is what iPhones and some Android browsers drop.
// No Firebase SDK here: FCM delivers a standard Web Push whose JSON is { notification: {title, body}, data: {url, id, …} },
// and this worker shows it. A notification is shown for EVERY push: Safari takes away push from a site that receives
// pushes without showing them, and Chrome shows its own "updated in the background" note instead.
const ICON = '/logo-icon.png';

function parse(event) {
  try { return event.data ? event.data.json() : {}; } catch (e) {
    try { return { notification: { body: event.data ? event.data.text() : '' } }; } catch (e2) { return {}; }
  }
}

self.addEventListener('push', (event) => {
  const payload = parse(event);
  const n = payload.notification || {};
  const data = payload.data || {};
  const title = n.title || data.title || 'HorCare';
  const body = n.body || data.body || '';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: ICON,
    badge: ICON,
    lang: 'th',
    tag: data.id || payload.fcmMessageId || undefined,
    renotify: !!(data.id || payload.fcmMessageId),
    data: { url: data.url || '/' },
    vibrate: [200, 100, 200],
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          // the app is open somewhere: bring it forward and tell it which screen the alert is about
          client.postMessage({ type: 'HORCARE_OPEN_URL', url });
          return client.focus();
        }
      }
      return self.clients.openWindow ? self.clients.openWindow(url) : undefined;
    })
  );
});
