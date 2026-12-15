import { test } from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, STALE_TICKET_DAYS, URGENT_REPEAT_MS, feedPeriod, feedPulse, idleDays, isAlarming, urgentRepeatDue, pulseTone, messagePreview, parseFeedId, sortFeed, staleItemId, taskItemId, type FeedItem, delayItemId, extensionItemId } from "./model";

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
  const first = staleItemId("s", ID.toUpperCase(), 1000);
  assert.equal(first, `s:${ID}:1000`);
  assert.notEqual(staleItemId("s", ID, 2000), first);
});

test("each delay level and each extension state is a new notification (2026-12-13)", () => {
  assert.equal(delayItemId(ID.toUpperCase(), 2), `d:${ID}:2`);
  assert.notEqual(delayItemId(ID, 3), delayItemId(ID, 2));
  assert.equal(extensionItemId(ID, "pending"), `x:${ID}:p`);
  assert.notEqual(extensionItemId(ID, "approved"), extensionItemId(ID, "rejected"));
});

test("feed ids", () => {
  assert.deepEqual(parseFeedId(`m:${ID}`), { source: "message", contactId: ID });
  assert.deepEqual(parseFeedId(`d:${ID}:3`), { source: "delay", id: ID, key: `d:${ID}:3` });
  assert.deepEqual(parseFeedId(`x:${ID.toUpperCase()}:a`), { source: "extension", id: ID, key: `x:${ID}:a` });
  assert.deepEqual(parseFeedId(`s:${ID.toUpperCase()}:5`), { source: "support", id: ID, key: `s:${ID}:5` });
  assert.deepEqual(parseFeedId(`n:${ID}`), { source: "direct", id: ID });
  assert.deepEqual(parseFeedId(`t:${ID.toUpperCase()}`), { source: "ticket", id: ID });
  for (const bad of ["t:42", `c:${ID}:1765000000000`, `d:${ID}:4`, `d:${ID}`, `x:${ID}:q`, `s:${ID}:99999999999999999`, "m:not-a-uuid", `x:${ID}`, 42, null]) {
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

test("assigned task ids carry the alert and its time", () => {
  const id = taskItemId(ID.toUpperCase(), "late", 1765000000000);
  assert.equal(id, `a:${ID}:l:1765000000000`);
  assert.deepEqual(parseFeedId(id), { source: "task", id: ID, key: id });
  assert.notEqual(taskItemId(ID, "started", 5), taskItemId(ID, "completed", 5));
  for (const bad of [`a:${ID}:x:5`, `a:${ID}:s`, `a:${ID}:s:0`, "a:42:s:5"]) assert.equal(parseFeedId(bad), null, bad);
});

test("the pulse counts unread notifications apart from messages, and a new message is a new id", () => {
  const base = { category: "messages" as const, priority: "normal" as const, read: false, contactId: ID, senderName: "Ali", preview: "hi" };
  const items: FeedItem[] = [
    { ...base, id: `m:${ID}`, source: "message", occurredAt: "2026-12-12T10:00:00.000Z", unreadCount: 3 },
    { id: `n:${ID}`, source: "direct", category: "tasks", priority: "urgent", occurredAt: "2026-12-12T09:00:00.000Z", read: false, title: "t", body: null },
    { id: `t:${ID}`, source: "ticket", category: "support", priority: "normal", occurredAt: "2026-12-12T08:00:00.000Z", read: true, ticketId: ID, number: 1, subject: "s", requester: "r", isNew: false },
  ];
  const pulse = feedPulse(items);
  assert.equal(pulse.unread, 1);
  assert.equal(pulse.urgent, 1);
  assert.equal(pulse.messages, 3);
  assert.deepEqual(pulse.items, [{ id: `m:${ID}#2026-12-12T10:00:00.000Z`, urgent: false }, { id: `n:${ID}`, urgent: true }]);
});

test("alert sounds: once per item, urgent wins, nothing on repeated checks", () => {
  const pulse = (items: { id: string; urgent: boolean }[]) => ({ unread: items.length, urgent: items.filter((i) => i.urgent).length, messages: 0, items, alarm: [] });
  const first = pulseTone(pulse([{ id: "a", urgent: false }]), null);
  assert.equal(first.tone, null, "first check with nothing urgent is silent");
  assert.equal(pulseTone(pulse([{ id: "a", urgent: true }]), null).tone, "urgent", "first check with urgent items waiting plays once");
  assert.equal(pulseTone(pulse([{ id: "a", urgent: false }]), first.seen).tone, null, "same item again: silent");
  const chime = pulseTone(pulse([{ id: "b", urgent: false }, { id: "a", urgent: false }]), first.seen);
  assert.equal(chime.tone, "chime");
  assert.equal(pulseTone(pulse([{ id: "c", urgent: true }, { id: "d", urgent: false }]), chime.seen).tone, "urgent");
  assert.equal(pulseTone(pulse([]), chime.seen).tone, null, "everything read: silent");
  assert.ok(chime.seen.has("a") && chime.seen.has("b"));
});

test("pop-ups: the new items only; on the first check, the urgent ones waiting", () => {
  const pulse = (items: { id: string; urgent: boolean }[]) => ({ unread: items.length, urgent: items.filter((i) => i.urgent).length, messages: 0, items, alarm: [] });
  const first = pulseTone(pulse([{ id: "a", urgent: false }, { id: "u", urgent: true }]), null);
  assert.deepEqual(first.fresh, [{ id: "u", urgent: true }], "first check: urgent waiting items only");
  assert.deepEqual(pulseTone(pulse([{ id: "a", urgent: false }, { id: "u", urgent: true }]), first.seen).fresh, [], "nothing new: no pop-up");
  const next = pulseTone(pulse([{ id: "b", urgent: false }, { id: "c", urgent: true }, { id: "a", urgent: false }]), first.seen);
  assert.deepEqual(next.fresh, [{ id: "b", urgent: false }, { id: "c", urgent: true }], "new items, regular and urgent, newest first");
});

test("urgent alarm: unacknowledged urgent items, read or not; messages badge counts only after the mark", () => {
  const direct = (id: string, priority: "urgent" | "normal", read: boolean, acked?: boolean): FeedItem =>
    ({ id, source: "direct", category: "tasks", priority, occurredAt: "2026-12-12T09:00:00.000Z", read, title: "t", body: null, ...(acked === undefined ? {} : { acked }) });
  const a = `n:${ID}`;
  const b = `n:${ID.replace(/^./, "b")}`;
  const items: FeedItem[] = [
    { id: `m:${ID}`, source: "message", category: "messages", priority: "normal", occurredAt: "2026-12-12T10:00:00.000Z", read: false, contactId: ID, senderName: "علي", preview: "مرحبا", unreadCount: 3, unseenCount: 1 },
    direct(a, "urgent", true, false),
    direct(b, "urgent", false, true),
    direct("n:c", "normal", false, false),
  ];
  const pulse = feedPulse(items);
  assert.deepEqual(pulse.alarm, [a], "read by opening the page but not acknowledged: still alarms; acknowledged: silent");
  assert.equal(pulse.unread, 2, "the read urgent item no longer counts on the badge");
  assert.equal(pulse.messages, 1, "messages badge counts only unseen messages");
  assert.equal(isAlarming(direct("n:x", "urgent", false)), true, "no acknowledgement recorded: alarms");
  assert.equal(isAlarming(direct("n:x", "normal", false)), false);
});

test("urgent repeat: one loop, never while muted or with nothing alarming", () => {
  const now = 1_000_000;
  assert.equal(urgentRepeatDue(1, false, null, now), true);
  assert.equal(urgentRepeatDue(0, false, null, now), false);
  assert.equal(urgentRepeatDue(2, true, null, now), false, "muted");
  assert.equal(urgentRepeatDue(1, false, now - 1000, now), false, "played a second ago (any tab)");
  assert.equal(urgentRepeatDue(1, false, now - URGENT_REPEAT_MS, now), true);
  assert.equal(urgentRepeatDue(1, false, now + 60_000, now), true, "a clock change never blocks the loop");
});
