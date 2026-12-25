/* Only the public shell is cached; no authenticated API, audio or conversation data. */
const CACHE = /* BUILD_CACHE */;
const ASSETS = /* BUILD_ASSETS */;
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("message-grid-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.search || url.hash) return;
  if (
    event.request.mode === "navigate" &&
    (url.pathname === "/" || url.pathname === "/chat")
  ) {
    event.respondWith(
      fetch(event.request).catch(() => caches.match("/")),
    );
    return;
  }
  if (ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname).then((cached) => cached || fetch(event.request)),
    );
    return;
  }
  // Cache non-precached hashed font/skin assets lazily on first use.
  // Never cache SPA HTML fallbacks returned for /assets/* requests.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(url.pathname).then((cached) => {
        const cachedType = cached?.headers.get("content-type") ?? "";
        if (cached && !cachedType.includes("text/html")) return cached;
        return fetch(event.request).then((response) => {
          const type = response.headers.get("content-type") ?? "";
          if (response.ok && !type.includes("text/html")) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(url.pathname, copy));
          }
          return response;
        });
      }),
    );
  }
});
self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("MESSAGE_GRID", {
      body: "New message",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: "message-grid",
      renotify: false,
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (clients) => {
        for (const client of clients) {
          if (new URL(client.url).origin === self.location.origin) {
            client.postMessage({ type: "push-open" });
            return client.focus();
          }
        }
        return self.clients.openWindow("/chat");
      }),
  );
});
