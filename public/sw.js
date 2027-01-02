/*
 * SUC Services without a connection (2026-12-27): opens the pages this account opened or was prepared for.
 *
 * - Pages: always from the server when it answers; its copy when it does not, or answers that it cannot make the page. Once
 *   the connection is known to be lost (2026-12-31), the copy opens at once and the server is not asked again for each page:
 *   the opened page asks once by itself, and says when the connection is back. A copy is kept only when the server marks the page as this
 *   account's (`X-Offline-Page: <account id>`), apart for each account, and is removed when the account signs out.
 * - The app's own files never change under their name: kept once.
 * - The files that read ID cards (`/ocr`): kept once used. Plates need none of them, their reader is part of the app. They keep
 *   their names: when `tesseract.js` is updated, STATIC needs a new name.
 * - The example photos of the camera box (`/photo-guide`): kept the same way.
 * - Photos of the pages (signed addresses): kept by their path, without the signature.
 * Nothing that is sent goes through here: work done offline is stored and sent by the page (`features/offline`).
 */
const STATIC = "suc-static-v1";
const IMAGES = "suc-images-v1";
const SETTINGS = "suc-settings-v1";
/** v2 (2026-12-31): copies kept before may be of pages that had failed. */
const PAGES = "suc-pages-v2:";
const OLD_PAGES = "suc-pages-v1:";
const USER_KEY = "/__suc/user";
const LOST_KEY = "/__suc/lost";
const OFFLINE_PAGE = "/offline.html";
const STATIC_MAX = 700;
const IMAGES_MAX = 400;
const PAGES_MAX = 120;
/** A page that takes longer is shown from its copy, when there is one; the server's own replaces it as soon as it answers. */
const PAGE_WAIT_MS = 3000;
/** Without a copy there is only the server to wait for. */
const NO_COPY_WAIT_MS = 30_000;
const NO_COPY_LOST_MS = 5000;
/** The question whether the server is there at all: a busy one takes a few seconds even for that. */
const PING_WAIT_MS = 8000;
/** A lost connection is believed this long after it was last noticed: longer than the pages wait between two questions (`connection.ts`). */
const LOST_MS = 90_000;
/** Only late so far: until the page that was opened has asked. */
const LATE_MS = 15_000;
/** An action that takes longer is still waited for; whether the connection is gone is asked meanwhile. */
const ACTION_SLOW_MS = 6000;
/** A page opened from its copy this many times in this long is loading itself over and over: the server is waited for instead. */
const COPIES_IN_A_ROW = 4;
const COPIES_WITHIN_MS = 10_000;
const IMAGE_BUCKETS = /\/storage\/v1\/object\/sign\/(worker-work-photos|maintenance-photos|profile-pictures|task-type-images|wallet-invoices)\//;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC).then((cache) => cache.add(new Request(OFFLINE_PAGE, { cache: "reload" }))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith(OLD_PAGES)) await caches.delete(name);
    await self.clients.claim();
  })());
});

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

let lostUntil = null;
/** Whether the connection is known to be lost: told by the pages, or noticed here. Outlives this worker, which the browser may stop at any time. */
async function isLost() {
  if (self.navigator.onLine === false) return true;
  if (lostUntil === null) {
    const saved = await (await caches.open(SETTINGS)).match(LOST_KEY);
    const until = saved ? Number(await saved.text()) : 0;
    lostUntil ??= until;
  }
  return Date.now() < lostUntil;
}

async function setLost(lost, ms = LOST_MS) {
  if (!lost && lostUntil === 0) return;
  lostUntil = lost ? Date.now() + ms : 0;
  const settings = await caches.open(SETTINGS);
  if (lost) await settings.put(LOST_KEY, new Response(String(lostUntil)));
  else await settings.delete(LOST_KEY);
}

/** Something got no answer: the page finds out, once, whether the connection is gone. */
async function askPage(event) {
  const client = event.clientId ? await self.clients.get(event.clientId) : null;
  if (client) client.postMessage({ type: "suc-unanswered" });
}

/** The page that asked was closed or loaded again: says nothing about the connection. */
const left = (request, error) => Boolean(request.signal && request.signal.aborted) || Boolean(error) && error.name === "AbortError";

/** The answer, or null when it takes longer. */
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms, null))]);

/** The server is there, but what is behind it is not (`proxy.ts`). Closed for maintenance is an answer, not a failure. */
const unavailable = (answer) => answer.status === 503 && !answer.headers.has("X-Suc-Closed");

/** Whether the server is there, however long the page itself takes. */
async function serverAnswers() {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), PING_WAIT_MS);
  try {
    return (await fetch("/api/ping?service", { method: "HEAD", cache: "no-store", credentials: "omit", signal: late.signal })).status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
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
  // A page whose content failed on the way never replaces a good copy: its answer began well, and the failure is written
  // further down, as React's mark in the page or only in its data (user report 2026-12-31: the failed page was kept, and
  // every refresh opened it again).
  if (/<template[^>]*\sdata-dgst="(?!BAILOUT)|:E\{\\?"digest\\?":\\?"(?!BAILOUT)/.test(html) || !html.includes("</html>")) return false;
  const cache = await caches.open(PAGES + owner);
  // Its files first: a browser closed half-way must not keep a page that cannot run.
  await keepFiles(html);
  // Put last, so the oldest are the first to go.
  await cache.delete(pageKey(url));
  await cache.put(pageKey(url), response);
  await trim(PAGES + owner, PAGES_MAX);
  return true;
}

/** The server says that this file never changes. */
const lasting = (file) => Boolean(file) && /immutable/.test(file.headers.get("Cache-Control") || "");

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
        if (lasting(await cache.match(file))) return;
        // No connection: this ends here, and the page is not kept either.
        const response = await fetch(file);
        if (response.status !== 200) return;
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
  // Named in Next's own code, but this app has no such files: asking for one only prints an error on a development server.
  return [...files].filter((file) => !file.includes("/_next/static/chunks/pages/"));
}

/** Pages that arrived but failed on the way ask for their copy (`openCopy`): the next opening of the address is the copy. */
const wanted = new Set();

/** Pages opened from their copy: each asks about itself once (`fromCopy`). "lost": the connection was known to be gone; "late": the server may only be slow. */
const copies = new Map();

/** When each address was last opened from its copy. */
const opened = new Map();
/** Whether the page keeps loading itself from its copy. */
function goesRound(key) {
  const times = (opened.get(key) || []).filter((at) => Date.now() - at < COPIES_WITHIN_MS);
  opened.set(key, times);
  return times.length >= COPIES_IN_A_ROW;
}

/**
 * Development only. The development server tells a page whose code is older than its own to load again. A copy is that
 * page, so it was opened, told to load again and opened again for good (user report 2026-12-31): a copy does not listen.
 */
const DEAF = `<script>window.WebSocket=new Proxy(window.WebSocket,{construct:function(W,a){return /_next\\/(webpack-)?hmr/.test(String(a[0]))?{readyState:0,send:function(){},close:function(){}}:Reflect.construct(W,a)}})</script>`;
async function withoutHotReload(copy) {
  // The live app has no port in its address.
  if (!self.location.port) return copy;
  const html = await copy.text();
  if (!/hmr-client/.test(html)) return new Response(html, copy);
  return new Response(html.replace(/<head[^>]*>/, (head) => head + DEAF), copy);
}

/** The page's copy for the signed-in account. The same page with another filter is better than none. */
async function copyOf(url, user) {
  if (!user || !(await signedIn())) return null;
  const cache = await caches.open(PAGES + user);
  return (await cache.match(pageKey(url))) || (await cache.match(pageKey(url), { ignoreSearch: true })) || null;
}

async function pageFor(event) {
  const url = event.request.url;
  const user = await account();
  const asked = wanted.delete(pageKey(url));
  const lost = await isLost();
  const copy = await copyOf(url, user);
  const openCopy = (why) => {
    copies.set(event.resultingClientId, why);
    opened.set(pageKey(url), [...(opened.get(pageKey(url)) || []), Date.now()]);
    return withoutHotReload(copy);
  };
  const round = Boolean(copy) && goesRound(pageKey(url));
  if (copy && (asked || lost) && !round) return openCopy(lost ? "lost" : "late");
  const late = new AbortController();
  const network = fetch(event.request, { signal: late.signal }).then((response) => {
    if (user) event.waitUntil(keepPage(url, response.clone()).catch(() => {}));
    return response;
  });
  const notHere = async () => (await caches.match(OFFLINE_PAGE)) || Response.error();
  // Believed to be lost, and no copy to open: asked at once, so "no internet" is never said on a belief alone.
  const there = lost && !copy ? serverAnswers() : null;
  try {
    let answer = await within(network, copy && !round ? PAGE_WAIT_MS : lost && !round ? NO_COPY_LOST_MS : NO_COPY_WAIT_MS);
    // Only slow (user report 2026-12-31: "no internet" over a page the server was still making): waited for, as without this worker.
    if (!answer && !copy) {
      if (!(await Promise.race([there || serverAnswers(), network.then(() => true)]))) return notHere();
      await setLost(false);
      answer = await network;
    }
    if (!answer) {
      // Given up: a browser has few connections to one server, and one that hangs holds up the files of the copy itself.
      late.abort();
      // The next page does not wait as long again.
      await setLost(true, LATE_MS);
      return openCopy("late");
    }
    if (unavailable(answer)) await setLost(true);
    // The server made this page, so it is there: its files must come from it too. Still believed lost, a new page ran the
    // older files kept here (2027-01-02, on a development server, whose files change under their name).
    else if (lost && answer.status < 500) await setLost(false);
    return copy && answer.status >= 500 && !answer.headers.has("X-Suc-Closed") ? openCopy(unavailable(answer) ? "lost" : "late") : answer;
  } catch (error) {
    if (!left(event.request, error)) await setLost(true);
    return copy ? openCopy("lost") : notHere();
  } finally {
    network.catch(() => {});
  }
}

/**
 * A page opened from a link inside the app: Next asks for its data. Without an answer it would wait for good; told that
 * there is none, it opens the address itself, which is the copy (`pageFor`).
 */
async function dataFor(event) {
  const { request } = event;
  if (await isLost()) return Response.error();
  const late = new AbortController();
  const network = fetch(request, { signal: late.signal });
  if (request.headers.has("next-router-prefetch")) return network;
  const address = new URL(request.url);
  address.searchParams.delete("_rsc");
  const key = pageKey(address.href);
  const toCopy = async () => {
    if (await copyOf(address.href, await account())) wanted.add(key);
  };
  // The page in front of the person reads itself again: it stays as it is meanwhile, however long that takes. Given up
  // early it would be loaded from its copy, which reads itself again: over and over with a slow server (2026-12-31).
  const itself = Boolean(request.referrer) && pageKey(request.referrer) === key;
  try {
    let answer = itself ? await network : await within(network, PAGE_WAIT_MS);
    if (!answer) {
      await askPage(event);
      if (await copyOf(address.href, await account())) {
        late.abort();
        await setLost(true, LATE_MS);
        wanted.add(key);
        return Response.error();
      }
      answer = await within(network, NO_COPY_WAIT_MS);
      if (!answer) return Response.error();
    }
    if (unavailable(answer)) {
      await setLost(true);
      await toCopy();
    }
    return answer;
  } catch (error) {
    if (left(request, error)) return Response.error();
    await setLost(true);
    await askPage(event);
    return Response.error();
  } finally {
    network.catch(() => {});
  }
}

async function fileFor(request) {
  const cache = await caches.open(STATIC);
  const saved = await cache.match(request);
  // Files of a development server change under their name: asked for again, the copy is for when there is no answer.
  if (saved && (lasting(saved) || !new URL(request.url).pathname.startsWith("/_next/static/") || await isLost())) return saved;
  const response = await fetch(request).catch((error) => { if (saved) return null; throw error; });
  if (!response) return saved;
  if (response.status === 200) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function imageFor(event) {
  const key = new URL(event.request.url);
  key.search = "";
  const cache = await caches.open(IMAGES);
  const here = await isLost() ? await cache.match(key.href) : null;
  if (here) return here;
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
  const slow = setTimeout(() => { void askPage(event); }, ACTION_SLOW_MS);
  try {
    // Known to be lost: said at once, instead of a button that stays busy.
    if (await isLost()) throw new TypeError("No connection");
    return await fetch(event.request);
  } catch (error) {
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    if (client) client.postMessage({ type: "suc-action-failed" });
    throw error;
  } finally {
    clearTimeout(slow);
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
  if (request.headers.get("rsc") === "1") return event.respondWith(dataFor(event));
  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/_next/image" || /^\/(icons|flags|ocr|photo-guide)\//.test(url.pathname)) event.respondWith(fileFor(request));
});

/** Prepares pages one after another, so the page in front of the person is never slowed down. */
let preparing = Promise.resolve();
/** A record's own page, linked to from a prepared page. */
const RECORD_LINK = /href="(\/(maintenance-cards|cards|vehicles|drivers|workshops|maintenance-centers|worker-evaluation)\/[0-9a-f]{8}-[0-9a-f-]{27})"/g;
/** Of each kind. */
const RECORDS_MAX = 15;
/** false: ended early, without a connection. `records`: also the page of each record a prepared page links to; without it, only those not here yet. */
async function prepare(paths, records) {
  const user = await account();
  if (!user) return false;
  const cache = await caches.open(PAGES + user);
  const linked = new Map();
  const queue = [...paths];
  for (let at = 0; at < queue.length; at += 1) {
    if (await isLost()) return false;
    const url = new URL(queue[at], self.location.origin).href;
    const record = at >= paths.length;
    if (record && !records && await cache.match(pageKey(url))) continue;
    try {
      const response = await fetch(url, { headers: { Accept: "text/html" }, credentials: "same-origin", redirect: "follow", cache: "no-store", signal: AbortSignal.timeout(NO_COPY_WAIT_MS) });
      if (response.status >= 500) return false;
      const html = record ? "" : await response.clone().text();
      if (!await keepPage(url, response)) continue;
      for (const [, link, kind] of html.matchAll(RECORD_LINK)) {
        if (!linked.has(kind)) linked.set(kind, new Set());
        const known = linked.get(kind);
        if (known.size < RECORDS_MAX && !known.has(link) && !paths.includes(link)) { known.add(link); queue.push(link); }
      }
    } catch {
      return false;
    }
  }
  return true;
}

self.addEventListener("message", (event) => {
  const message = event.data || {};
  const reply = (value) => event.ports[0] && event.ports[0].postMessage(value);
  if (message.type === "account") event.waitUntil(setAccount(String(message.id || "")).then(() => reply(true)));
  if (message.type === "connection") event.waitUntil(setLost(!message.online));
  if (message.type === "fromCopy") {
    const id = event.source ? event.source.id : "";
    reply(copies.get(id) || false);
    copies.delete(id);
  }
  if (message.type === "openCopy") event.waitUntil(account().then(async (user) => {
    const key = pageKey(String(message.url));
    const cache = user ? await caches.open(PAGES + user) : null;
    const here = Boolean(cache && ((await cache.match(key)) || (await cache.match(key, { ignoreSearch: true }))));
    if (here) wanted.add(key);
    reply(here);
  }).catch(() => reply(false)));
  if (message.type === "prepare" && Array.isArray(message.paths)) {
    preparing = preparing.then(() => prepare(message.paths.filter((path) => typeof path === "string" && path.startsWith("/")), Boolean(message.records))).catch(() => false);
    event.waitUntil(preparing.then(reply));
  }
});
