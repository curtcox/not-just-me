// Shows Not Just Me notices (STATUS V3). Messages arrive encrypted to this browser; they hold only a
// short line and the request's address in the app.
self.addEventListener('push', (event) => {
  let message = { title: 'Not Just Me', body: 'Something needs your attention', url: '/app/' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // Keep the generic text.
  }
  const url = typeof message.url === 'string' && message.url.startsWith('/app/') ? message.url : '/app/';
  event.waitUntil(self.registration.showNotification(message.title, { body: message.body, tag: message.tag, icon: '/favicon.svg', data: { url } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/app/', self.location.origin).href;
  event.waitUntil((async () => {
    for (const client of await self.clients.matchAll({ type: 'window' })) {
      if (new URL(client.url).pathname.startsWith('/app/')) {
        await client.navigate(url);
        return client.focus();
      }
    }
    return self.clients.openWindow(url);
  })());
});
