import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DAY_MS, POPUP_MS, STALE_TICKET_DAYS, URGENT_REPEAT_MS, cursorAfter, isCritical, popupLevel, readOnView, feedDayStart, feedPage, feedPeriod, isAfterCursor, parseFeedCursor, feedPulse, idleDays, isAlarming, urgentRepeatDue, pulseTone, messagePreview, parseFeedId, sortFeed, staleItemId, taskItemId, tripItemId, holdItemId, appealItemId, type FeedItem, delayItemId, extensionItemId, FEED_SOURCES, mergePulse, sourcesOf, touchesFeed, WELCOME_TITLE,
} from "./model";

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
  assert.deepEqual(parseFeedId(`r:${ID.toUpperCase()}`), { source: "trip", id: ID, key: `r:${ID}` });
  assert.equal(tripItemId(ID.toUpperCase()), `r:${ID}`);
  assert.equal(parseFeedId(`r:${ID}:1`), null);
  // Appeals (2026-12-22): open, kept, modified, reopened; each state is news again.
  assert.deepEqual(parseFeedId(`p:${ID.toUpperCase()}:m`), { source: "appeal", id: ID, key: `p:${ID}:m` });
  assert.equal(appealItemId(ID.toUpperCase(), "open"), `p:${ID}:o`);
  assert.notEqual(appealItemId(ID, "kept"), appealItemId(ID, "reopened"));
  assert.equal(parseFeedId(`p:${ID}:w`), null);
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
  for (const bad of [`a:${ID}:z:5`, `a:${ID}:s`, `a:${ID}:s:0`, "a:42:s:5"]) assert.equal(parseFeedId(bad), null, bad);
});

test("the pulse counts unread notifications apart from messages (conversations), and a new message is a new id", () => {
  const base = { category: "messages" as const, priority: "normal" as const, read: false, contactId: ID, senderName: "Ali", preview: "hi" };
  const items: FeedItem[] = [
    { ...base, id: `m:${ID}`, source: "message", occurredAt: "2026-12-12T10:00:00.000Z", unreadCount: 3 },
    { id: `n:${ID}`, source: "direct", category: "tasks", priority: "urgent", occurredAt: "2026-12-12T09:00:00.000Z", read: false, title: "t", body: null },
    { id: `t:${ID}`, source: "ticket", category: "support", priority: "normal", occurredAt: "2026-12-12T08:00:00.000Z", read: true, ticketId: ID, number: 1, subject: "s", requester: "r", isNew: false },
  ];
  const pulse = feedPulse(items);
  assert.equal(pulse.unread, 1);
  assert.equal(pulse.urgent, 1);
  assert.equal(pulse.messages, 1, "one unread conversation, however many messages it holds");
  assert.deepEqual(pulse.items, [{ id: `m:${ID}#2026-12-12T10:00:00.000Z`, urgent: false, critical: false, at: Date.parse("2026-12-12T10:00:00.000Z") }, { id: `n:${ID}`, urgent: true, critical: false, at: Date.parse("2026-12-12T09:00:00.000Z") }]);
});

test("alert sounds: only new notifications, urgent wins, silent on the first and repeated checks", () => {
  const pulse = (items: { id: string; urgent: boolean }[]) => ({ unread: items.length, urgent: items.filter((i) => i.urgent).length, messages: 0, items, alarm: [], sources: {} });
  const first = pulseTone(pulse([{ id: "a", urgent: false }]), null);
  assert.equal(first.tone, null, "first check is silent");
  assert.equal(pulseTone(pulse([{ id: "a", urgent: true }]), null).tone, null, "urgent items waiting at sign-in are not new: silent (critical ones ring through the alarm loop)");
  assert.equal(pulseTone(pulse([{ id: "a", urgent: false }]), first.seen).tone, null, "same item again (automatic refresh): silent");
  const chime = pulseTone(pulse([{ id: "b", urgent: false }, { id: "a", urgent: false }]), first.seen);
  assert.equal(chime.tone, "chime");
  assert.equal(pulseTone(pulse([{ id: "c", urgent: true }, { id: "d", urgent: false }]), chime.seen).tone, "urgent", "several at once: one sound, the stronger");
  assert.equal(pulseTone(pulse([]), chime.seen).tone, null, "everything read: silent");
  assert.ok(chime.seen.has("a") && chime.seen.has("b"));
});

test("pop-ups: the new items only, never on the first check", () => {
  const pulse = (items: { id: string; urgent: boolean; critical?: boolean }[]) => ({ unread: items.length, urgent: items.filter((i) => i.urgent).length, messages: 0, items, alarm: [], sources: {} });
  const first = pulseTone(pulse([{ id: "a", urgent: false }, { id: "u", urgent: true }]), null);
  assert.deepEqual(first.fresh, [], "first check: nothing (critical pop-ups follow the alarm list)");
  assert.deepEqual(pulseTone(pulse([{ id: "a", urgent: false }, { id: "u", urgent: true }]), first.seen).fresh, [], "nothing new: no pop-up");
  const next = pulseTone(pulse([{ id: "b", urgent: false }, { id: "c", urgent: true, critical: true }, { id: "a", urgent: false }]), first.seen);
  assert.deepEqual(next.fresh, [{ id: "b", urgent: false }, { id: "c", urgent: true, critical: true }], "new items, newest first");
});

test("the welcome of a new account pops up on the first check, and only then", () => {
  const welcome: FeedItem = { id: `n:${ID}`, source: "direct", category: "approvals", priority: "normal", occurredAt: "2026-12-27T09:00:00.000Z", read: false, title: WELCOME_TITLE, body: '{"name":"سارة"}' };
  const other: FeedItem = { ...welcome, id: `n:${ID.replace("4f", "5f")}`, title: "recovery:asked", body: "{}" };
  const first = pulseTone(feedPulse([welcome, other]), null);
  assert.deepEqual(first.fresh.map((item) => item.id), [welcome.id]);
  assert.equal(first.tone, "chime");
  assert.deepEqual(pulseTone(feedPulse([welcome, other]), first.seen).fresh, []);
  assert.deepEqual(pulseTone(feedPulse([{ ...welcome, read: true }]), null).fresh, [], "read: never again");
});

const delay = (level: 1 | 2 | 3, kind: "maintenance" | "road", extra: Partial<{ read: boolean; acked: boolean }> = {}): FeedItem => ({
  id: delayItemId(ID, level), source: "delay", category: kind === "road" ? "trips" : "maintenance", priority: level === 3 || kind === "road" ? "urgent" : "normal",
  occurredAt: "2026-12-12T09:00:00.000Z", read: false, delayId: ID, kind, type: "stalled", level, paused: false, cardId: null, number: 1,
  tripId: null, vehicle: null, branch: null, reason: null, responsible: null, mine: false, ...extra,
});

test("critical: level-3 delays and road incidents only; other urgent items are urgent", () => {
  assert.equal(isCritical(delay(3, "maintenance")), true);
  assert.equal(isCritical(delay(2, "road")), true);
  assert.equal(isCritical(delay(2, "maintenance")), false);
  const lateTask: FeedItem = { id: `n:${ID}`, source: "direct", category: "tasks", priority: "urgent", occurredAt: "2026-12-12T09:00:00.000Z", read: false, title: "t", body: null };
  assert.equal(isCritical(lateTask), false);
  // A fault report in a critical category (2026-12-22) is stored urgent; a normal one is not critical.
  const fault: FeedItem = { ...lateTask, category: "maintenance", entityType: "vehicle_fault", entityId: ID };
  assert.equal(isCritical(fault), true);
  assert.equal(isCritical({ ...fault, priority: "normal" }), false);
  assert.equal(popupLevel({ urgent: true, critical: true }), "critical");
  assert.equal(popupLevel({ urgent: true }), "urgent");
  assert.equal(popupLevel({ urgent: false }), "normal");
  assert.deepEqual(POPUP_MS, { normal: 7_000, urgent: 15_000, critical: null });
});

test("alarm: critical items until acknowledged; reading never stops it, urgent items never alarm", () => {
  const items: FeedItem[] = [
    { id: `m:${ID}`, source: "message", category: "messages", priority: "normal", occurredAt: "2026-12-12T10:00:00.000Z", read: false, contactId: ID, senderName: "علي", preview: "مرحبا", unreadCount: 3 },
    { id: `m:${ID.replace(/^./, "c")}`, source: "message", category: "messages", priority: "normal", occurredAt: "2026-12-12T08:00:00.000Z", read: true, contactId: ID, senderName: "x", preview: "p", unreadCount: 0 },
    delay(3, "maintenance", { read: true, acked: false }),
    { ...delay(1, "road", { acked: true }), id: delayItemId(ID.replace(/^./, "b"), 2) },
    { id: "n:c", source: "direct", category: "tasks", priority: "urgent", occurredAt: "2026-12-12T09:00:00.000Z", read: false, title: "t", body: null },
  ];
  const pulse = feedPulse(items);
  assert.deepEqual(pulse.alarm, [delayItemId(ID, 3)], "read (page opened) but not acknowledged: alarms; acknowledged: silent; urgent task: no alarm");
  assert.equal(pulse.unread, 2, "the read critical item no longer counts on the badge");
  assert.equal(pulse.messages, 1, "messages badge: unread conversations only (an opened one no longer counts)");
  assert.equal(isAlarming(delay(3, "maintenance", { read: true })), true, "read, no acknowledgement: alarms");
  assert.equal(isAlarming(delay(3, "maintenance", { acked: true })), false);
});

test("read on view: unread notifications displayed, never messages or tickets; the bell skips critical ones", () => {
  const items: FeedItem[] = [
    { id: `m:${ID}`, source: "message", category: "messages", priority: "normal", occurredAt: "2026-12-12T10:00:00.000Z", read: false, contactId: ID, senderName: "x", preview: "p", unreadCount: 1 },
    { id: `t:${ID}`, source: "ticket", category: "support", priority: "normal", occurredAt: "2026-12-12T10:00:00.000Z", read: false, ticketId: ID, number: 1, subject: "s", requester: "r", isNew: true },
    delay(3, "maintenance"),
    { id: "n:a", source: "direct", category: "tasks", priority: "normal", occurredAt: "2026-12-12T09:00:00.000Z", read: false, title: "t", body: null },
    { id: "n:b", source: "direct", category: "tasks", priority: "normal", occurredAt: "2026-12-12T09:00:00.000Z", read: true, title: "t", body: null },
  ];
  assert.deepEqual(readOnView(items), [delayItemId(ID, 3), "n:a"], "Notifications page: critical items are read too (their alarm goes on)");
  assert.deepEqual(readOnView(items, { skipCritical: true }), ["n:a"], "header bell");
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

const at = (id: string, time: number): FeedItem => ({ id, source: "direct", category: "messages", priority: "normal", occurredAt: new Date(time).toISOString(), read: false, title: id, body: null });
const n = (digit: string) => `n:${digit.repeat(8)}-1c2b-4c3d-8e9f-0a1b2c3d4e5f`;

test("the feed day starts at midnight in Riyadh", () => {
  // 2026-12-06 00:30 Riyadh = 2026-12-05 21:30 UTC; the day began 2026-12-05 21:00 UTC.
  assert.equal(feedDayStart(Date.UTC(2026, 11, 5, 21, 30)), Date.UTC(2026, 11, 5, 21, 0));
  assert.equal(feedDayStart(Date.UTC(2026, 11, 5, 20, 59)), Date.UTC(2026, 11, 4, 21, 0));
  const start = feedDayStart(Date.UTC(2026, 11, 5, 21, 30));
  assert.equal(feedPeriod(start, Date.UTC(2026, 11, 5, 21, 30)), "today");
  assert.equal(feedPeriod(start - 1, Date.UTC(2026, 11, 5, 21, 30)), "yesterday");
});

test("cursor: pages follow sortFeed order without gaps or repeats, ties included", () => {
  const base = Date.UTC(2026, 11, 1);
  const all = sortFeed([at(n("a"), base), at(n("b"), base), at(n("c"), base), at(n("1"), base + 5), at(n("2"), base - 5), at("d:" + ID + ":1", base)]);
  const pages: string[] = [];
  let cursor = { at: base + 10, id: null } as ReturnType<typeof cursorAfter>;
  for (let guard = 0; guard < 10; guard += 1) {
    const page = feedPage(all.filter((item) => isAfterCursor(item, cursor)), 2, null);
    pages.push(...page.items.map((item) => item.id));
    if (!page.hasMore) break;
    cursor = cursorAfter(page.items[page.items.length - 1]);
  }
  assert.deepEqual(pages, all.map((item) => item.id));
});

test("cursor: id null is strictly older than its time (today stays out of Earlier)", () => {
  const start = Date.UTC(2026, 11, 1);
  assert.equal(isAfterCursor(at(n("a"), start), { at: start, id: null }), false);
  assert.equal(isAfterCursor(at(n("a"), start - 1), { at: start, id: null }), true);
});

test("page: stops before the millisecond where stored rows were cut off, and has more", () => {
  const base = Date.UTC(2026, 11, 1);
  const page = feedPage([at(n("a"), base + 2), at(n("b"), base + 1), at(n("c"), base)], 10, base);
  assert.deepEqual(page.items.map((item) => item.id), [n("a"), n("b")]);
  assert.equal(page.hasMore, true);
  const full = feedPage([at(n("a"), base + 2), at(n("b"), base + 1)], 1, null);
  assert.deepEqual([full.items.length, full.hasMore], [1, true]);
  assert.equal(feedPage([at(n("a"), base)], 1, null).hasMore, false);
  // Everything in the cut-off millisecond: still progresses.
  assert.equal(feedPage([at(n("a"), base)], 10, base).items.length, 1);
});

test("cursor from the browser: only a positive time and a feed id or null", () => {
  assert.deepEqual(parseFeedCursor({ at: 5, id: null }), { at: 5, id: null });
  assert.deepEqual(parseFeedCursor({ at: 5, id: n("a") }), { at: 5, id: n("a") });
  for (const bad of [null, "x", { at: 0, id: null }, { at: 1.5, id: null }, { at: "5", id: null }, { at: 5, id: "x" }, { at: 5 }]) assert.equal(parseFeedCursor(bad), null);
});

test("trip start: urgent with a tone and a 15-second pop-up, never critical", () => {
  const trip: FeedItem = {
    id: tripItemId("5b2c0e0e-1111-4c1c-9d1d-000000000001"), source: "trip", category: "trips", priority: "urgent", occurredAt: "2026-12-17T08:00:00.000Z",
    read: false, tripId: "5b2c0e0e-1111-4c1c-9d1d-000000000001", vehicle: "ABC 123", driver: "سالم", branch: "الرياض", destination: null, vehicleState: "maintenance",
  };
  assert.equal(isCritical(trip), false);
  assert.equal(isAlarming(trip), false);
  const pulse = feedPulse([trip]);
  assert.equal(pulse.urgent, 1);
  assert.deepEqual(pulse.alarm, []);
  const arrival = pulse.items.find((item) => item.id === trip.id);
  assert.ok(arrival);
  assert.equal(popupLevel(arrival), "urgent");
  assert.equal(POPUP_MS[popupLevel(arrival)], 15_000);
});

test("offers, missed offers, long trips and hold requests have their own ids (2026-12-20)", () => {
  const id = "0b6e3c8a-6d1f-4c1e-9a0e-2f9d4c3b2a10";
  for (const [key, source] of [[taskItemId(id, "offer", 5), "task"], [taskItemId(id, "missed", 5), "task"], [taskItemId(id, "autoClosed", 5), "task"], [tripItemId(id), "trip"], [tripItemId(id, true), "trip"], [holdItemId(id, "pending"), "hold"], [holdItemId(id, "rejected"), "hold"]] as const) {
    assert.deepEqual(parseFeedId(key), { source, id, key });
  }
  assert.notEqual(tripItemId(id), tripItemId(id, true));
  for (const bad of [`r:${id}:x`, `h:${id}`, `h:${id}:z`, `a:${id}:z:5`]) assert.equal(parseFeedId(bad), null, bad);
});

test("one source read again alone changes only its own counts, items and alarms", () => {
  const pulse = (sources: Parameters<typeof mergePulse>[0]["sources"], items: { id: string; urgent: boolean; at: number }[], alarm: string[] = []) => ({ unread: 0, urgent: 0, messages: 0, items, alarm, sources });
  const before = pulse({ message: { unread: 1, urgent: 0 }, delay: { unread: 2, urgent: 1 } }, [{ id: "m:1", urgent: false, at: 5 }, { id: "d:1", urgent: true, at: 3 }], ["d:1"]);
  const after = mergePulse(before, pulse({ message: { unread: 2, urgent: 0 } }, [{ id: "m:2", urgent: false, at: 4 }]), ["message"]);
  assert.deepEqual([after.unread, after.urgent, after.messages], [2, 1, 2]);
  assert.deepEqual(after.items.map((item) => item.id), ["m:2", "d:1"]);
  assert.deepEqual(after.alarm, ["d:1"], "a delay's alarm is never lost by reading messages");
  const quiet = mergePulse(after, pulse({}, []), ["delay"]);
  assert.deepEqual([quiet.unread, quiet.messages, quiet.alarm.length], [0, 2, 0]);
});

test("a change reads only its sources, and only when it can matter to the reader", () => {
  const signal = (area: string, extra: object = {}) => ({ area, id: "1", wide: false, refs: null, branch: null, chat: null, ...extra }) as Parameters<typeof touchesFeed>[0];
  assert.deepEqual(sourcesOf(null), FEED_SOURCES);
  assert.deepEqual(sourcesOf([signal("messages"), signal("messages")]), ["message"]);
  const chat = (event: string, by: string) => signal("messages", { chat: { event, by, contact: "c", message: null, at: null } });
  assert.equal(touchesFeed(chat("new", "other"), "me"), true);
  assert.equal(touchesFeed(chat("new", "me"), "me"), false, "one's own message");
  assert.equal(touchesFeed(chat("read", "me"), "me"), true, "read on another device");
  assert.equal(touchesFeed(chat("read", "other"), "me"), false, "a tick");
  assert.equal(touchesFeed(signal("messages", { chat: { event: "changed", by: null, contact: "c", group: false, message: "m", at: null } }), "me"), true, "an edit or delete may change a count");
  assert.equal(touchesFeed(signal("vault"), "me"), false);
  assert.equal(touchesFeed(signal("tasks", { wide: true }), "me"), false, "told to the people of the task themselves");
});
