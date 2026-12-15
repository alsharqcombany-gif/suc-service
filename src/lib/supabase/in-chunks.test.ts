import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IN_CHUNK, inChunks } from "./in-chunks";

const ids = (count: number) => Array.from({ length: count }, (_, index) => `id-${index}`);

describe("inChunks", () => {
  it("splits a long id list so no single request carries more than the chunk size", async () => {
    const sizes: number[] = [];
    const result = await inChunks(ids(250), async (chunk) => { sizes.push(chunk.length); return { data: chunk.map((id) => ({ id })), error: null }; });
    assert.deepEqual(sizes, [IN_CHUNK, IN_CHUNK, 50]);
    assert.equal(result.data.length, 250);
    assert.equal(result.error, null);
  });

  it("honours a smaller chunk size and makes no request for an empty list", async () => {
    let calls = 0;
    const empty = await inChunks([], async () => { calls += 1; return { data: [], error: null }; });
    assert.equal(calls, 0);
    assert.deepEqual(empty.data, []);
    const sizes: number[] = [];
    await inChunks(ids(60), async (chunk) => { sizes.push(chunk.length); return { data: [], error: null }; }, 25);
    assert.deepEqual(sizes, [25, 25, 10]);
  });

  it("returns the first error so callers fail as before", async () => {
    const result = await inChunks(ids(150), async (chunk) => (chunk[0] === "id-100" ? { data: null, error: { code: "XX000" } } : { data: [{ id: chunk[0] }], error: null }));
    assert.deepEqual(result.error, { code: "XX000" });
  });
});
