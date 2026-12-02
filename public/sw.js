/* CareerAgent service worker — offline shell + runtime asset caching.
   API calls are NEVER cached or intercepted. */
const VERSION = "v3";
const STATIC = `careeragent-static-${VERSION}`;
const RUNTIME = `careeragent-runtime-${VERSION}`;
const CORE = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC)
      .then((cache) => Promise.allSettled(CORE.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC && k !== RUNTIME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (url.pathname.startsWith("/api/")) return; // always live

  // Page navigations: network first, fall back to the cached app shell (offline).
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(STATIC).then((c) => c.put("/index.html", copy)).catch(() => {});
          }
          return res;
        })
          .catch(async () => (await caches.match(req)) || (await caches.match("/index.html")) || Response.error()),
    );
    return;
  }

  // Same-origin assets + Google Fonts: stale-while-revalidate.
  const cacheable =
    url.origin === self.location.origin || url.hostname === "fonts.gstatic.com" || url.hostname === "fonts.googleapis.com";
  if (!cacheable) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && (res.ok || res.type === "opaque")) {
            const copy = res.clone();
            caches.open(RUNTIME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
          .catch(() => cached || Response.error());
      return cached || network;
    }),
  );
});
