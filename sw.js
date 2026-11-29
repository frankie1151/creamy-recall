"use strict";

const CACHE_NAME = "creamy-recall-cu-upgrade-1";
const CACHE_PREFIX = "creamy-recall-";

const APP_FILES = [
  "./",
  "./index.html",
  "./style.css?v=20260829-speech-v3-answer-menu",
  "./cloze.css?v=6",
  "./upgrade.css?v=cu-upgrade-1",
  "./cloze.js?v=6",
  "./script.js?v=highlight-shortcut-k-1",
  "./upgrade.js?v=cu-upgrade-1",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();

    await Promise.all(
      names
        .filter(name =>
          name.startsWith(CACHE_PREFIX) &&
          name !== CACHE_NAME
        )
        .map(name => caches.delete(name))
    );

    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const network = fetch(request);

  /*
   * waitUntil 保護背景快取寫入。
   * 此快取只處理同源網站資源，不處理 Supabase。
   */
  event.waitUntil(
    network.then(async response => {
      if (!response.ok) return;

      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }).catch(() => {})
  );

  event.respondWith((async () => {
    try {
      const response = await network;

      if (response.ok) return response;

      /*
       * 網站暫時回傳錯誤時，優先使用舊的可用程式。
       */
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      return cached || response;
    } catch {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      if (cached) return cached;

      if (request.mode === "navigate") {
        const home =
          await cache.match("./index.html") ||
          await cache.match("./");

        if (home) return home;
      }

      return new Response("目前離線，這個資源尚未快取。", {
        status: 503,
        headers: {
          "Content-Type": "text/plain; charset=utf-8"
        }
      });
    }
  })());
});
