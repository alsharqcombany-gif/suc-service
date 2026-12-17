import assert from "node:assert/strict";
import test from "node:test";
import { appendPage, PageCache, withLoadedTail } from "./paged-list";

const list = (...ids: number[]) => ids.map((id) => ({ id }));

test("append: adds the next page without repeating items", () => {
  const next = appendPage({ items: list(1, 2, 3), hasMore: true }, { items: list(3, 4, 5), hasMore: false });
  assert.deepEqual(next.items.map((item) => item.id), [1, 2, 3, 4, 5]);
  assert.equal(next.hasMore, false);
});

test("cache: restores loaded pages while the first page is unchanged", () => {
  const cache = new PageCache(4);
  cache.keep("events|", { items: list(9, 8, 7, 6), hasMore: true });
  const restored = cache.restore("events|", { items: list(9, 8), hasMore: true });
  assert.deepEqual(restored.items.map((item) => item.id), [9, 8, 7, 6]);
});

test("cache: the restored list starts with the fresh first page, not the kept copy", () => {
  const cache = new PageCache(4);
  const kept = { items: [{ id: 2, read: false }, { id: 1, read: false }], hasMore: false };
  cache.keep("feed|", kept);
  const restored = cache.restore("feed|", { items: [{ id: 2, read: true }], hasMore: true });
  assert.deepEqual(restored.items, [{ id: 2, read: true }, { id: 1, read: false }]);
  assert.equal(restored.hasMore, false);
});

test("cache: a new record on the first page starts the list again", () => {
  const cache = new PageCache(4);
  cache.keep("events|", { items: list(9, 8, 7, 6), hasMore: true });
  const first = { items: list(10, 9), hasMore: true };
  assert.equal(cache.restore("events|", first), first);
});

test("cache: other keys, empty first pages and no key are never restored", () => {
  const cache = new PageCache(4);
  cache.keep("events|a", { items: list(3, 2, 1), hasMore: false });
  const first = { items: list(3), hasMore: true };
  assert.equal(cache.restore("events|b", first), first);
  assert.equal(cache.restore(null, first), first);
  const empty = { items: [], hasMore: false };
  assert.equal(cache.restore("events|a", empty), empty);
});

test("cache: keeps at most its capacity, dropping the least recently kept", () => {
  const cache = new PageCache(2);
  cache.keep("a", { items: list(2, 1), hasMore: false });
  cache.keep("b", { items: list(2, 1), hasMore: false });
  cache.keep("a", { items: list(2, 1), hasMore: false });
  cache.keep("c", { items: list(2, 1), hasMore: false });
  const first = { items: list(2), hasMore: true };
  assert.equal(cache.restore("b", first), first);
  assert.equal(cache.restore("a", first).items.length, 2);
  assert.equal(cache.restore("c", first).items.length, 2);
});

test("withLoadedTail: keeps loaded pages only at the same version", () => {
  const loaded = { items: list(9, 8, 7, 6), hasMore: true, cursor: "c6", version: "3" };
  const same = withLoadedTail(loaded, { items: list(9, 8), hasMore: true, cursor: "c8", version: "3" });
  assert.deepEqual(same.items.map((item) => item.id), [9, 8, 7, 6]);
  assert.equal(same.cursor, "c6");
  const changed = withLoadedTail(loaded, { items: list(9, 8), hasMore: true, cursor: "c8", version: "4" });
  assert.deepEqual(changed.items.map((item) => item.id), [9, 8]);
  assert.equal(changed.cursor, "c8");
});

test("append: keeps the server cursor of the newest page", () => {
  const next = appendPage({ items: list(1), hasMore: true, cursor: "a", version: "v" }, { items: list(2), hasMore: true, cursor: "b" });
  assert.equal(next.cursor, "b");
  assert.equal(next.version, "v");
});
