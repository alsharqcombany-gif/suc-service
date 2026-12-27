/*
 * SUC Services without a connection (2026-12-27): opens the pages this account opened or was prepared for.
 *
 * - Pages: always from the server when it answers. A copy is kept only when the server marks the page as this
 *   account's (`X-Offline-Page: <account id>`), apart for each account, and is removed when the account signs out.
 * - The app's own files never change under their name: kept once.
 * - Photos of the pages (signed addresses): kept by their path, without the signature.
 * Nothing that is sent goes through here: work done offline is stored and sent by the page (`features/offline`).
 */
const STATIC = "suc-static-v1";
const IMAGES = "suc-images-v1";
const SETTINGS = "suc-settings-v1";
const PAGES = "suc-pages-v1:";
const USER_KEY = "/__suc/user";
const OFFLINE_PAGE = "/offline.html";
const STATIC_MAX = 700;
const IMAGES_MAX = 400;
const PAGES_MAX = 80;
/** A page that takes longer is shown from its copy, when there is one. */
const PAGE_WAIT_MS = 8000;
const IMAGE_BUCKETS = /\/storage\/v1\/object\/sign\/(worker-work-photos|maintenance-photos|profile-pictures|task-type-images|wallet-invoices)\//;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((cache) => cache.add(new Request(OFFLINE_PAGE, { cache: "reload" }))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => { event.waitUntil(self.clients.claim()); });

async function account() {
  const saved = await (await caches.open(SETTINGS)).match(USER_KEY);
  return saved ? saved.text() : "";
}

async function setAccount(id) {
  const settings = await caches.open(SETTINGS);
  if (id) await settings.put(USER_KEY, new Response(id));
  else await settings.delete(USER_KEY);
  for (const name of await caches.keys()) if (name.startsWith(PAGES) && name !== PAGES + id) await caches.delete(name);
  if (!id) await caches.delete(IMAGES);
}

/** false: this browser says that nobody is signed in. Browsers that cannot say are checked by the page itself. */
async function signedIn() {
  if (!self.cookieStore) return true;
  try {
    return (await self.cookieStore.getAll()).some((cookie) => /^sb-.+-auth-token(\.\d+)?$/.test(cookie.name));
  } catch {
    return true;
  }
}

async function trim(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) if (!key.url.endsWith(OFFLINE_PAGE)) await cache.delete(key);
}

const pageKey = (url) => { const key = new URL(url); key.hash = ""; return key.href; };

/** Keeps a page and the files it is made of. */
async function keepPage(url, response) {
  const owner = response.headers.get("X-Offline-Page");
  if (!owner || response.status !== 200 || response.redirected || owner !== await account()) return false;
  const html = await response.clone().text();
  const cache = await caches.open(PAGES + owner);
  // Put last, so the oldest are the first to go.
  await cache.delete(pageKey(url));
  await cache.put(pageKey(url), response);
  await keepFiles(html);
  await trim(PAGES + owner, PAGES_MAX);
  return true;
}

/** The scripts, styles and fonts named in a page, and those named in them. */
async function keepFiles(text) {
  const cache = await caches.open(STATIC);
  const seen = new Set();
  let next = filesIn(text, self.location.origin + "/");
  while (next.length > 0) {
    const found = [];
    for (let at = 0; at < next.length; at += 6) {
      await Promise.all(next.slice(at, at + 6).map(async (file) => {
        if (seen.has(file)) return;
        seen.add(file);
        if (await cache.match(file)) return;
        const response = await fetch(file).catch(() => null);
        if (!response || response.status !== 200) return;
        if (/\.(js|css)$/.test(file)) found.push(...filesIn(await response.clone().text(), file));
        await cache.put(file, response).catch(() => {});
      }));
    }
    next = found.filter((file) => !seen.has(file));
  }
  await trim(STATIC, STATIC_MAX);
}

function filesIn(text, base) {
  const files = new Set();
  for (const [match] of text.matchAll(/\/_next\/static\/[\w\-./~]+\.(?:js|css|woff2?)/g)) files.add(new URL(match, base).href);
  if (base.endsWith(".js")) for (const [, match] of text.matchAll(/["'](static\/chunks\/[\w\-./~]+\.(?:js|css))["']/g)) files.add(new URL("/_next/" + match, base).href);
  if (base.endsWith(".css")) for (const [, match] of text.matchAll(/url\(["']?(\.\.?\/[\w\-./~]+)["']?\)/g)) files.add(new URL(match, base).href);
  return [...files];
}

async function pageFor(event) {
  const url = event.request.url;
  const user = await account();
  const saved = async () => {
    if (!user || !(await signedIn())) return null;
    const cache = await caches.open(PAGES + user);
    // The same page with another filter is better than none.
    return (await cache.match(pageKey(url))) || (await cache.match(pageKey(url), { ignoreSearch: true })) || null;
  };
  const network = fetch(event.request).then((response) => {
    if (user) event.waitUntil(keepPage(url, response.clone()).catch(() => {}));
    return response;
  });
  const copy = await saved();
  try {
    if (!copy) return await network;
    const late = new Promise((resolve) => setTimeout(resolve, PAGE_WAIT_MS, null));
    return (await Promise.race([network, late])) || copy;
  } catch {
    if (copy) return copy;
    const offline = await caches.match(OFFLINE_PAGE);
    return offline || Response.error();
  } finally {
    network.catch(() => {});
  }
}

async function fileFor(request) {
  const cache = await caches.open(STATIC);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.status === 200) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function imageFor(event) {
  const key = new URL(event.request.url);
  key.search = "";
  const cache = await caches.open(IMAGES);
  try {
    const response = await fetch(event.request.url, { mode: "cors", credentials: "omit" });
    if (response.status === 200) event.waitUntil(cache.put(key.href, response.clone()).then(() => trim(IMAGES, IMAGES_MAX)).catch(() => {}));
    return response;
  } catch {
    const saved = await cache.match(key.href);
    return saved || Response.error();
  }
}

/** An action of a page that needs the server got no answer: the page says so (nothing of it was stored or sent). */
async function actionFor(event) {
  try {
    return await fetch(event.request);
  } catch (error) {
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    if (client) client.postMessage({ type: "suc-action-failed" });
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    if (request.method === "GET" && request.destination === "image" && IMAGE_BUCKETS.test(url.pathname)) event.respondWith(imageFor(event));
    return;
  }
  if (request.method === "POST" && request.headers.has("next-action")) return event.respondWith(actionFor(event));
  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    if (/^\/(api|auth|view)(\/|$)/.test(url.pathname) || url.pathname === OFFLINE_PAGE) return;
    return event.respondWith(pageFor(event));
  }
  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/_next/image" || /^\/(icons|flags)\//.test(url.pathname)) event.respondWith(fileFor(request));
});

/** Prepares pages one after another, so the page in front of the person is never slowed down. */
let preparing = Promise.resolve();
async function prepare(paths, onlyMissing) {
  const user = await account();
  if (!user) return;
  const cache = await caches.open(PAGES + user);
  for (const path of paths) {
    const url = new URL(path, self.location.origin).href;
    if (onlyMissing && await cache.match(pageKey(url))) continue;
    try {
      const response = await fetch(url, { headers: { Accept: "text/html" }, credentials: "same-origin", redirect: "follow", cache: "no-store" });
      await keepPage(url, response);
    } catch {
      return;
    }
  }
}

self.addEventListener("message", (event) => {
  const message = event.data || {};
  const reply = (value) => event.ports[0] && event.ports[0].postMessage(value);
  if (message.type === "account") event.waitUntil(setAccount(String(message.id || "")).then(() => reply(true)));
  if (message.type === "prepare" && Array.isArray(message.paths)) {
    preparing = preparing.then(() => prepare(message.paths.filter((path) => typeof path === "string" && path.startsWith("/")), Boolean(message.onlyMissing))).catch(() => {});
    event.waitUntil(preparing.then(() => reply(true)));
  }
});
