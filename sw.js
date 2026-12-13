// Abre o app ao tocar na notificação
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then(janelas => janelas[0] ? janelas[0].focus() : clients.openWindow('./')));
});
