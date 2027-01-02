import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

/** `public/sw.js` itself, in a small browser: what it keeps and what it opens (user report 2026-12-31). */
const SITE = "https://suc.example";
const USER = "11111111-1111-4111-8111-111111111111";
type Listener = (event: Record<string, unknown>) => void;

const strip = (url: string) => url.split("?")[0];
class FakeCache {
  readonly entries = new Map<string, Response>();
  private readonly key = (key: string | Request) => new URL(typeof key === "string" ? key : key.url, SITE).href;
  async match(key: string | Request, options?: { ignoreSearch?: boolean }) {
    const wanted = this.key(key);
    const found = this.entries.get(wanted) ?? (options?.ignoreSearch ? [...this.entries].find(([url]) => strip(url) === strip(wanted))?.[1] : undefined);
    return found?.clone();
  }
  async put(key: string | Request, response: Response) { this.entries.set(this.key(key), response); }
  async delete(key: string | Request) { return this.entries.delete(this.key(key)); }
  async keys() { return [...this.entries.keys()].map((url) => ({ url })); }
  async add() { /* the offline page */ }
}

function worker(answer: (url: string) => Promise<Response>, port = "") {
  const listeners = new Map<string, Listener>();
  const stores = new Map<string, FakeCache>();
  const asked: string[] = [];
  const open = async (name: string) => { if (!stores.has(name)) stores.set(name, new FakeCache()); return stores.get(name)!; };
  const self = {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    navigator: { onLine: true }, location: { origin: SITE, port }, clients: { get: async () => null, claim: async () => {} }, skipWaiting: async () => {},
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name), match: async () => new Response("offline page") };
  const fetch = (request: string | { url: string }) => {
    const url = new URL(typeof request === "string" ? request : request.url, SITE).href;
    asked.push(new URL(url).pathname);
    return answer(url);
  };
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), { self, caches, fetch, Response, Request, URL, AbortController, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms / 100), clearTimeout, console });
  const tell = async (data: unknown) => {
    const work: Promise<unknown>[] = [];
    listeners.get("message")!({ data, ports: [], source: null, waitUntil: (promise: Promise<unknown>) => work.push(promise) });
    await Promise.all(work);
  };
  const request = async (path: string, extra: Record<string, unknown>) => {
    const work: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    listeners.get("fetch")!({ request: { url: SITE + path, method: "GET", headers: new Headers(), ...extra }, resultingClientId: "page", clientId: "", waitUntil: (promise: Promise<unknown>) => work.push(promise), respondWith: (promise: Promise<Response>) => { response = promise; } });
    const result = await response!;
    await Promise.all(work);
    return result;
  };
  return { tell, asked, visit: (path: string) => request(path, { mode: "navigate" }), file: (path: string) => request(path, {}), data: (path: string, from = "") => request(path, { mode: "cors", headers: new Headers({ rsc: "1" }), referrer: from && SITE + from }) };
}
const page = (body: string, status = 200) => new Response(`<html>${body}</html>`, { status, headers: { "X-Offline-Page": USER } });

test("without a connection a page opens as it was last shown, and the server is not asked again", async () => {
  let gone = false;
  const sw = worker(async () => { if (gone) throw new TypeError("no network"); return page("tasks"); });
  await sw.tell({ type: "account", id: USER });
  await sw.visit("/work");
  gone = true;
  assert.match(await (await sw.visit("/work")).text(), /tasks/);
  const before = sw.asked.length;
  assert.match(await (await sw.visit("/work?day=2")).text(), /tasks/);
  assert.equal((await sw.data("/work?_rsc=1")).type, "error");
  assert.equal(sw.asked.length, before);
  gone = false;
  await sw.tell({ type: "connection", online: true });
  await sw.visit("/work");
  assert.equal(sw.asked.length, before + 1);
});

test("a page that failed on the way never replaces the good copy", async () => {
  const failures = ['<script>push("6:E{\\"digest\\":\\"330\\"}")</script>', '<template data-dgst="330"></template>'];
  for (const failure of failures) {
    let body = "good";
    const sw = worker(async () => page(body));
    await sw.tell({ type: "account", id: USER });
    await sw.visit("/branches");
    body = failure;
    await sw.visit("/branches");
    await sw.tell({ type: "connection", online: false });
    assert.match(await (await sw.visit("/branches")).text(), /good/);
  }
});

test("a server that does not answer is waited for once", async () => {
  let hangs = false;
  const sw = worker(() => (hangs ? new Promise<Response>(() => {}) : Promise.resolve(page("trips"))));
  await sw.tell({ type: "account", id: USER });
  await sw.visit("/trips");
  hangs = true;
  assert.match(await (await sw.visit("/trips")).text(), /trips/);
  const before = sw.asked.length;
  assert.match(await (await sw.visit("/trips")).text(), /trips/);
  assert.equal(sw.asked.length, before);
});

test("a page that keeps loading itself from its copy gets the server's own instead", async () => {
  let gone = true;
  const sw = worker(async () => { if (gone) throw new TypeError("no network"); return page("new"); });
  await sw.tell({ type: "account", id: USER });
  gone = false;
  await sw.visit("/");
  gone = true;
  for (let i = 0; i < 4; i += 1) assert.match(await (await sw.visit("/")).text(), /new/);
  const before = sw.asked.length;
  // Still believed to be lost: asked all the same, and the copy opens when there really is no answer.
  assert.match(await (await sw.visit("/")).text(), /new/);
  assert.equal(sw.asked.length, before + 1);
});

test("a page closed before its answer says nothing about the connection", async () => {
  let closed = false;
  const sw = worker(async () => { if (closed) throw new DOMException("closed", "AbortError"); return page("home"); });
  await sw.tell({ type: "account", id: USER });
  await sw.visit("/");
  closed = true;
  await sw.data("/work?_rsc=1");
  closed = false;
  const before = sw.asked.length;
  await sw.visit("/");
  assert.equal(sw.asked.length, before + 1);
});

test("a copy on a development server does not listen to its order to load again", async () => {
  for (const port of ["3000", ""]) {
    const sw = worker(async () => page('<head><script src="/_next/static/chunks/hmr-client.js"></script></head>'), port);
    await sw.tell({ type: "account", id: USER });
    assert.doesNotMatch(await (await sw.visit("/")).text(), /new Proxy/);
    await sw.tell({ type: "connection", online: false });
    assert.equal(/<head><script>window\.WebSocket=new Proxy/.test(await (await sw.visit("/")).text()), port !== "");
  }
});

test("a page that reads itself again waits for a slow server; another page opens from its copy", async () => {
  let slow = false;
  // Longer than a page is waited for (3 s, a hundred times faster here).
  const sw = worker(() => new Promise((resolve) => setTimeout(() => resolve(page("fresh")), slow ? 60 : 0)));
  await sw.tell({ type: "account", id: USER });
  await sw.visit("/work");
  slow = true;
  assert.match(await (await sw.data("/work?_rsc=1", "/work")).text(), /fresh/);
  assert.equal((await sw.data("/work?_rsc=1", "/")).type, "error");
});

test("without a copy, \"no internet\" is said only when the server really does not answer", async () => {
  let there = true;
  // The page takes longer than a lost connection is waited for (5 s, a hundred times faster here); the check answers at once.
  const sw = worker((url) => {
    if (url.includes("/api/ping")) return there ? Promise.resolve(new Response(null, { status: 204 })) : Promise.reject(new TypeError("no network"));
    return there ? new Promise((resolve) => setTimeout(() => resolve(page("task")), 120)) : new Promise<Response>(() => {});
  });
  await sw.tell({ type: "account", id: USER });
  await sw.tell({ type: "connection", online: false });
  assert.match(await (await sw.visit("/tasks/1")).text(), /task/);
  there = false;
  await sw.tell({ type: "connection", online: false });
  assert.match(await (await sw.visit("/tasks/2")).text(), /offline page/);
});

test("a page that the server made gets the server's files, not the older ones kept here", async () => {
  const file = "/_next/static/chunks/login.js";
  let code = "old";
  // A development server: its files change under their name.
  const sw = worker(async (url) => (url.endsWith(file) ? new Response(code) : new Response("<html>sign in</html>")), "3000");
  await sw.visit("/login");
  assert.equal(await (await sw.file(file)).text(), "old");
  code = "new";
  await sw.tell({ type: "connection", online: false });
  await sw.visit("/login");
  assert.equal(await (await sw.file(file)).text(), "new");
});

test("the example photos of the camera box are kept once used", async () => {
  let gone = false;
  const sw = worker(async () => { if (gone) throw new TypeError("no network"); return new Response("photo"); });
  await sw.file("/photo-guide/plate-top.webp");
  gone = true;
  assert.equal(await (await sw.file("/photo-guide/plate-top.webp")).text(), "photo");
});

test("the files that read an ID card are kept once used", async () => {
  let gone = false;
  const sw = worker(async () => { if (gone) throw new TypeError("no network"); return new Response("letters"); });
  await sw.file("/ocr/eng.traineddata.gz");
  gone = true;
  assert.equal(await (await sw.file("/ocr/eng.traineddata.gz")).text(), "letters");
});
