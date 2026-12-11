// Memo Order (Issue #156): service worker. Same shape as the other standalone pages of this project (2026-12-10).
// Keeps the page's own files so the app opens without the site (orders and payments still need the Solana RPC).
// It never touches requests to other addresses (the Solana RPC) and does nothing in the background.
// When FILES or any file changes, raise VERSION (and APP_VERSION in core.js to the same string).
"use strict";
const VERSION = "memo_order-v10";   // same string as APP_VERSION in core.js
const FILES = ["./", "index.html", "qr.js", "core.js", "wallet.js", "app.js", "style.css", "manifest.webmanifest", "icon.svg", "icon-maskable.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("memo_order-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.searchParams.has("fresh")) return;   // "Check for update" reads sw.js past the cache
  e.respondWith(
    caches.open(VERSION).then((c) =>
      c.match(req, { ignoreSearch: true }).then((hit) => {
        const fresh = fetch(req)
          .then((res) => { if (res.ok) c.put(req, res.clone()); return res; })
          .catch(() => hit || (req.mode === "navigate" ? c.match("index.html") : Response.error()));
        if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
        return fresh;
      })
    )
  );
});
