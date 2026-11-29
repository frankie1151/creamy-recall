"use strict";

const CACHE_NAME = "creamy-recall-integrated-3";
const CACHE_PREFIX = "creamy-recall-";

const APP_FILES = [
  "./",
  "./index.html",
  "./style.css?v=recall-repair-4,
  "./cloze.css?v=6",
  "./cloze.js?v=6",
  "./script.js?v=recall-repair-4",
  "./recall-upgrade.js?v=recall-repair-4",
   "./recall-repair-v4.js?v=4",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    await cache.addAll(
      APP_FILES.map(path => new Request(
        new URL(path, self.location.href),
        { cache: "reload" }
      ))
    );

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

  // 外部請求，包括 Supabase，維持原本直接連線。
  if (url.origin !== self.location.origin) return;

  // 略過不支援一般快取處理的部分內容請求。
  if (request.headers.has("range")) return;

  const responsePromise = (async () => {
    const cache = await caches.open(CACHE_NAME);

    try {
      const response = await fetch(request, {
        cache: "no-cache"
      });

      if (response.ok && response.status !== 206) {
        // 快取寫入失敗不應阻止網站取得網絡內容。
        try {
          await cache.put(request, response.clone());
        } catch (error) {
          console.warn("程式快取寫入失敗", error);
        }

        return response;
      }

      const cached = await cache.match(request);
      return cached || response;
    } catch {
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
  })();

  event.respondWith(responsePromise);
  event.waitUntil(
    responsePromise.then(() => undefined).catch(() => undefined)
  );
});
