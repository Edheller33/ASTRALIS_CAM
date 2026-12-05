const CACHE_NAME = "astralis-cam-v1.2.0";
const CORE_ASSETS = [
  "./", "./index.html", "./manifest.webmanifest", "./app.css", "./icon.svg",
  "./app.js", "./ephemeris.js", "./orientation.js", "./pipeline.js", "./controller.js", "./vault.js"
];
const OPTIONAL_ASSETS = ["./ext.css", "./ext.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // cache:"reload" evita que la caché HTTP de GitHub Pages entregue archivos viejos
      await cache.addAll(CORE_ASSETS.map((u) => new Request(u, { cache: "reload" })));
      await Promise.allSettled(OPTIONAL_ASSETS.map((u) => cache.add(new Request(u, { cache: "reload" }))));
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // CelesTrak va directo a la red

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put("./index.html", clone));
          }
          return res;
        })
        .catch(() => caches.match("./index.html").then((r) => r || caches.match("./")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === "basic") {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || net;
    })
  );
});
