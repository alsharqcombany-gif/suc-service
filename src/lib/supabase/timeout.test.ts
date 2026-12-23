import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { FILE_TIMEOUT_MS, fetchWithTimeout, REQUEST_TIMEOUT_MS, timeoutFor } from "./timeout";

const base = "https://x.supabase.co";

describe("Supabase request time limit", () => {
  let server: Server;
  let url = "";
  let hits = 0;
  before(async () => {
    server = createServer((request, response) => {
      hits += 1;
      if (request.url?.includes("/fast")) return void response.setHeader("content-type", "application/json").end("[{\"id\":1}]");
      // Headers arrive, the body never ends.
      if (request.url?.includes("/stalled")) return void response.writeHead(200, { "content-type": "application/json" }).write("[");
      // Anything else never answers.
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); });
  const client = () => createClient(url, "key", { global: { fetch: fetchWithTimeout(() => 150) }, auth: { persistSession: false, autoRefreshToken: false } });

  it("gives files longer than everything else", () => {
    assert.equal(timeoutFor(`${base}/rest/v1/trips?select=id`), REQUEST_TIMEOUT_MS);
    assert.equal(timeoutFor(`${base}/auth/v1/user`), REQUEST_TIMEOUT_MS);
    assert.equal(timeoutFor(`${base}/storage/v1/object/sign/photos/a.jpg`), REQUEST_TIMEOUT_MS);
    assert.equal(timeoutFor(`${base}/storage/v1/object/photos/a.jpg`), FILE_TIMEOUT_MS);
  });

  it("answers normally within the limit", async () => {
    assert.deepEqual((await client().from("fast").select("id")).data, [{ id: 1 }]);
  });

  it("returns an error, after one attempt, when the database does not answer or stalls midway", async () => {
    for (const table of ["silent", "stalled"]) {
      hits = 0;
      const startedAt = Date.now();
      const { data, error } = await client().from(table).select("id");
      assert.equal(data, null, table);
      assert.ok(error, table);
      assert.equal(hits, 1, `${table}: not repeated`);
      assert.ok(Date.now() - startedAt < 900, table);
    }
  });

  it("reports a silent Auth server as unreachable, not as signed out", async () => {
    const { data, error } = await client().auth.getUser("a.b.c");
    assert.equal(data.user, null);
    assert.ok(isAuthRetryableFetchError(error));
  });

  it("keeps the caller's own signal", async () => {
    const controller = new AbortController();
    const pending = fetchWithTimeout(() => 5_000)(`${url}/silent`, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  });
});
