import { test } from "node:test";
import assert from "node:assert/strict";
import { readAll, READ_PAGE } from "./read-all";

const source = Array.from({ length: 2_345 }, (_, index) => index);
const pager = (calls: [number, number][]) => async (from: number, to: number) => {
  calls.push([from, to]);
  return { data: source.slice(from, Math.min(to + 1, from + READ_PAGE)), error: null };
};

test("reads past the 1000-row response cap, page by page", async () => {
  const calls: [number, number][] = [];
  const { data, error } = await readAll(pager(calls));
  assert.equal(error, null);
  assert.equal(data.length, 2_345);
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("an error stops the read and is returned", async () => {
  const { data, error } = await readAll(async (from) => (from === 0 ? { data: source.slice(0, 1000), error: null } : { data: null, error: { code: "57014" } }));
  assert.equal(data.length, 1000);
  assert.deepEqual(error, { code: "57014" });
});
