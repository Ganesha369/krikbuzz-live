// Offline support: the app shell and last match data are kept, so the scorecard opens without a network.
const CACHE = "krikbuzz-v1";
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/icon.svg", "/manifest.webmanifest"])).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const keep = (key, res) => { if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); } return res; };
  if (e.request.mode === "navigate") return e.respondWith(fetch(e.request).then((r) => keep("/", r)).catch(() => caches.match("/")));
  if (url.pathname.startsWith("/assets/")) return e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => keep(e.request, r))));
  if (/^\/api\/matches(\/[\w-]+)?$/.test(url.pathname)) return e.respondWith(fetch(e.request).then((r) => keep(e.request, r)).catch(async () => (await caches.match(e.request)) || Response.error()));
});
self.addEventListener("push", (e) => { const d = e.data ? e.data.json() : {}; e.waitUntil(self.registration.showNotification(d.title || "Wicket!", { body: d.body, tag: d.tag, renotify: true, icon: "/icon-192.png" })); });
self.addEventListener("notificationclick", (e) => { e.notification.close(); e.waitUntil(self.clients.matchAll({ type: "window" }).then((ws) => (ws[0] ? ws[0].focus() : self.clients.openWindow("/")))); });
