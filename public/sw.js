// Shows a notification when our server rings (worker/push.ts). What rings is empty, so this asks the server what is new. Nothing else runs here: no page or file goes through it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('push', (e) => e.waitUntil((async () => {
  let n = { title: 'Skyline Map', body: '', url: '/?news' };
  try { const r = await fetch('/account/note', { cache: 'no-store' }); if (r.ok) n = await r.json(); } catch { /* offline again: browsers want something shown all the same */ }
  await self.registration.showNotification(n.title, { body: n.body, icon: '/icon-192.png', tag: 'news', renotify: true, data: n.url });
})()));
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow(e.notification.data)); });
