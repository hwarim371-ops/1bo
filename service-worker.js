"use strict";

const scope = self.registration.scope;
const cachePrefix = `hwarim-journal-shell:${scope}:`;
const cacheName = cachePrefix + "v2";
const assets = new Set([
  "index.html", "styles.css", "field-ui.css", "app.js", "app-config.js",
  "administrator-access.js", "project-directory.js", "sheet-data.js", "field-ui.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png"
].map(path => new URL(path, scope).href));
const indexUrl = new URL("index.html", scope).href;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    [...assets].map(url => new Request(url, { cache: "reload" }))
  )));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(cachePrefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if ([...url.searchParams.keys()].some(key => key !== "v")) return;
  url.search = "";
  const key = url.href === scope ? indexUrl : url.href;
  if (!assets.has(key)) return;

  event.respondWith((async () => {
    let response;
    try {
      response = await fetch(request);
    } catch (error) {
      const cache = await caches.open(cacheName);
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
    if (response.ok && response.type === "basic" && !response.redirected) {
      const copy = response.clone();
      event.waitUntil(caches.open(cacheName).then(cache => cache.put(key, copy)).catch(() => {}));
    }
    return response;
  })());
});
