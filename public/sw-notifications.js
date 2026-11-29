// Notification-only worker. Deliberately no fetch handler, push server, or cache.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/m/today';

  // Only same-origin paths are honoured: a forged notification payload can
  // never redirect the field user to an attacker-controlled URL.
  let safePath = '/m/today';
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin && parsed.pathname.startsWith('/')) {
      safePath = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch (error) {
    safePath = '/m/today';
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        // Prefer an existing mobile workspace client, most recently the visible
        // one, so the tap lands in the SPA the user already has open.
        let mobileClient = null;
        for (const client of clientList) {
          let pathname = '';
          try {
            pathname = new URL(client.url).pathname;
          } catch (error) {
            continue;
          }
          if (!pathname.startsWith('/m')) continue;
          if (
            !mobileClient ||
            (client.visibilityState === 'visible' && mobileClient.visibilityState !== 'visible')
          ) {
            mobileClient = client;
          }
        }

        if (mobileClient) {
          // SPA routing: focus the client and hand it the route over
          // postMessage. A full-document re-navigation would reload the
          // document and wipe any unsaved form the user still had open.
          const focusPromise =
            typeof mobileClient.focus === 'function'
              ? Promise.resolve(mobileClient.focus()).catch(() => undefined)
              : Promise.resolve();
          return focusPromise.then(() => {
            try {
              mobileClient.postMessage({ type: 'mm:open-route', url: safePath });
            } catch (error) {
              // A closed or dying client simply loses the route message.
            }
            return undefined;
          });
        }

        if (self.clients.openWindow) return self.clients.openWindow(safePath);
        return undefined;
      }),
  );
});
