// Service worker for the NexDesk PWA. Pre-caches the app shell during install and
// serves same-origin GET requests network-first with cache and offline fallbacks.

const CACHE_NAME = "shiftlog-cache-v2";
// Core app-shell URLs pre-cached during install.
const STATIC_ASSETS = [
  "/",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

// Install event - cache core shell
// Caches the shell assets, tolerating partial precache failures, then activates immediately.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn("ServiceWorker precache partial failure:", err);
      });
    })
  );
  self.skipWaiting();
});

// Activate event - cleanup stale caches
// Clears caches from older service worker versions and takes control of open pages.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Fetch event - Network-first with cache fallback for static assets
// Intercepts GET requests and responds with fresh network data when available.
self.addEventListener("fetch", (event) => {
  // Only handle GET requests
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Account pages can contain private data. Never persist them in the browser cache.
  if (url.pathname.startsWith("/api/") || url.pathname !== "/" && !url.pathname.startsWith("/_next/") && !url.pathname.startsWith("/icons/")) {
    return;
  }

  // Answer with the network request first; the catch block handles offline fallbacks.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // Clone and store in cache if valid
        if (response && response.status === 200 && response.type === "basic") {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(() => {
        // Fallback to cache when offline
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          // Navigation requests during offline mode fall back to the cached app shell.
          if (event.request.mode === "navigate") {
            return caches.match("/");
          }
          return new Response("Offline content not available", {
            status: 503,
            statusText: "Offline",
          });
        });
      })
  );
});
