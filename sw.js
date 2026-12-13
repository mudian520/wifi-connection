/* オフラインでも使えるように、アプリと部品を端末に保存する */
const APP_CACHE = "wifi-app-v2";
const CDN_CACHE = "wifi-cdn-v2";
const NETWORK_TIMEOUT_MS = 4000;

const APP_FILES = [
  "./",
  "index.html",
  "style.css",
  "parser.js",
  "camera.js",
  "app.js",
  "ocr-worker.js",
  "site.webmanifest",
  "images/favicon.ico",
  "images/icon-192.png",
];

// バージョン固定の部品(内容は変わらない)
const CDN_FILES = [
  "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js",
  "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js",
  "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
  "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js",
];

// OCR本体と言語データは、初回の利用時にここから保存する
const CDN_HOSTS = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com", "tessdata.projectnaptha.com"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(APP_CACHE).then((cache) => cache.addAll(APP_FILES)),
      caches.open(CDN_CACHE).then((cache) => cache.addAll(CDN_FILES)),
    ]).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            // 同じドメインの他のアプリのキャッシュは消さない
            .filter((name) => name.startsWith("wifi-"))
            .filter((name) => name !== APP_CACHE && name !== CDN_CACHE)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

// 部品: 保存済みを優先
async function cacheFirst(url) {
  const cache = await caches.open(CDN_CACHE);
  const cached = await cache.match(url);
  if (cached) return cached;

  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (response.ok) await cache.put(url, response.clone());
  return response;
}

// アプリ本体: 最新を優先し、通信できなければ保存済みを使う
async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  const cached = () => cache.match(request, { ignoreSearch: true });
  const network = fetch(request.url, { cache: "no-cache" }).then(async (response) => {
    if (response.ok) await cache.put(request.url, response.clone());
    return response;
  });
  // 通信が遅い場合は、保存済みがあればそれを返す
  const slow = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS)).then(
    async () => (await cached()) || network
  );

  try {
    return await Promise.race([network, slow]);
  } catch (error) {
    const fallback = await cached();
    if (fallback) return fallback;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(request.url));
  } else if (request.url.startsWith(self.registration.scope)) {
    event.respondWith(networkFirst(request));
  }
});
