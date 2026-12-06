import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, STALE_TICKET_DAYS, feedPeriod, idleDays, messagePreview, parseFeedId, sortFeed, staleItemId, type FeedItem } from "./model";

const HOUR = 60 * 60_000;
const ID = "4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f";

test("periods are Saudi calendar days, not UTC days", () => {
  // 2026-12-06 00:30 in Riyadh (UTC+3) is 2026-12-05 21:30 UTC.
  const now = Date.UTC(2026, 11, 5, 21, 30);
  assert.equal(feedPeriod(Date.UTC(2026, 11, 5, 21, 10), now), "today");
  assert.equal(feedPeriod(Date.UTC(2026, 11, 5, 20, 50), now), "yesterday", "23:50 Riyadh is yesterday although it is the same UTC day");
  assert.equal(feedPeriod(Date.UTC(2026, 11, 4, 20, 0), now), "earlier");
  assert.equal(feedPeriod(now + 5 * 60_000, now), "today", "slight clock skew stays today");
});

test("a ticket is stalled only after four full days without an update", () => {
  const now = Date.UTC(2026, 11, 6, 12);
  assert.equal(STALE_TICKET_DAYS, 4);
  assert.equal(idleDays(now - 4 * DAY_MS + HOUR, now), null, "3 days 23 hours is not yet stalled");
  assert.equal(idleDays(now - 4 * DAY_MS, now), 4);
  assert.equal(idleDays(now - 9 * DAY_MS - HOUR, now), 9);
});

test("a ticket that stalls again after an update is a new notification", () => {
  const first = staleItemId("c", ID.toUpperCase(), 1000);
  assert.equal(first, `c:${ID}:1000`);
  assert.notEqual(staleItemId("c", ID, 2000), first);
});

test("feed ids", () => {
  assert.deepEqual(parseFeedId(`m:${ID}`), { source: "message", contactId: ID });
  assert.deepEqual(parseFeedId(`c:${ID}:1765000000000`), { source: "card", id: ID, key: `c:${ID}:1765000000000` });
  assert.deepEqual(parseFeedId(`s:${ID.toUpperCase()}:5`), { source: "support", id: ID, key: `s:${ID}:5` });
  assert.deepEqual(parseFeedId(`n:${ID}`), { source: "direct", id: ID });
  assert.deepEqual(parseFeedId(`t:${ID.toUpperCase()}`), { source: "ticket", id: ID });
  for (const bad of ["t:42", `c:${ID}`, `c:${ID}:0`, `c:${ID}:-1`, `s:${ID}:99999999999999999`, "m:not-a-uuid", `x:${ID}`, 42, null]) {
    assert.equal(parseFeedId(bad), null, String(bad));
  }
});

test("message preview is one line and bounded", () => {
  assert.equal(messagePreview("  hello\n\nthere  "), "hello there");
  const long = messagePreview("x".repeat(500));
  assert.equal(long.length, 140);
  assert.ok(long.endsWith("…"));
});

test("newest first", () => {
  const item = (id: string, at: number): FeedItem => ({ id, source: "direct", category: "messages", priority: "normal", occurredAt: new Date(at).toISOString(), read: false, title: id, body: null });
  const t = Date.UTC(2026, 11, 6, 8);
  assert.deepEqual(sortFeed([item("n:a", t - HOUR), item("n:b", t), item("n:c", t - 2 * HOUR)]).map((i) => i.id), ["n:b", "n:a", "n:c"]);
});
