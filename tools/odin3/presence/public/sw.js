self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(clients.claim()));

self.addEventListener("push", (event) => {
	const { title, body, tag, url } = event.data.json();
	event.waitUntil(registration.showNotification(title, { body, tag, renotify: true, icon: "/icon-192.png", badge: "/badge.png", data: url }));
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	event.waitUntil((async () => {
		const [open] = await clients.matchAll({ type: "window" });
		return open ? open.focus() : clients.openWindow(event.notification.data);
	})());
});
