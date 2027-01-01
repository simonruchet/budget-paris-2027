const CACHE_NAME = "life-shell-v12";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css?v=12",
  "./css/styles.css",
  "./js/config.js",
  "./js/finance.js",
  "./js/utils.js",
  "./js/export.js",
  "./js/supabase-client.js",
  "./js/offline-queue.js",
  "./js/demo-store.js",
  "./js/modals.js",
  "./js/app.js?v=12",
  "./js/app.js",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          SHELL_ASSETS.map((url) =>
            cache.add(new Request(url, { cache: "no-cache" })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Ne jamais mettre en cache les appels Supabase (Auth, REST, Storage, Realtime)
  if (url.hostname.endsWith("supabase.co")) {
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  // Network-First strict (cache: "no-cache") pour éviter tout mélange d'anciennes/nouvelles versions
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const exact = await caches.match(req);
        if (exact) return exact;
        // Ne renvoyer index.html QUE pour une navigation HTML (jamais pour un fichier .js ou .css !)
        if (req.mode === "navigate") {
          return (await caches.match("./index.html")) || (await caches.match("./"));
        }
        return new Response("Offline", { status: 503, statusText: "Offline" });
      })
  );
});
