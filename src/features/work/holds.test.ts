import { test } from "node:test";
import assert from "node:assert/strict";
import { heldMs, HOLD_REASON_MAX, holdErrorOf, NO_HOLDS, parseHoldReason, summarizeHolds, type Hold } from "./holds";

const T0 = Date.parse("2026-12-20T08:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const granted = (start: number, patch: Partial<Hold> = {}): Hold => ({ reason: "Waiting for parts", voiceUrl: null, decidedBy: null, needsApproval: false, status: "granted", requestedAt: at(start), startedAt: at(start), endsAt: at(start + 15), endedAt: null, openEnded: false, byAdmin: false, priority: null, ...patch });
const request = (start: number, status: Hold["status"]): Hold => ({ reason: "Waiting for parts", voiceUrl: null, decidedBy: null, needsApproval: true, status, requestedAt: at(start), startedAt: null, endsAt: null, endedAt: null, openEnded: false, byAdmin: false, priority: null });

test("the first hold needs nobody; after it every hold needs approval", () => {
  assert.deepEqual(summarizeHolds([], T0), NO_HOLDS);
  const running = summarizeHolds([granted(0)], T0 + 5 * 60_000);
  assert.deepEqual(running, { count: 1, minutes: 5, paused: true, until: at(15), requested: false, rejected: false, priorityOpen: false, needsApproval: true, entries: [{ reason: "Waiting for parts", voiceUrl: null, status: "granted", at: at(0), until: at(15), minutes: 5, decidedBy: null, openEnded: false }] });
  assert.equal(summarizeHolds([granted(0)], T0 + 15 * 60_000).until, null, "over after 15 minutes");
});

test("held time counts each hold to its real end, and requests not at all", () => {
  const holds = [granted(0, { endedAt: at(4) }), granted(20, { needsApproval: true }), request(40, "rejected")];
  assert.equal(heldMs(holds, T0 + 25 * 60_000), 9 * 60_000);
  assert.equal(heldMs(holds, T0 + 100 * 60_000), 19 * 60_000);
  const summary = summarizeHolds(holds, T0 + 100 * 60_000);
  assert.deepEqual([summary.count, summary.minutes, summary.rejected], [2, 19, true]);
});

test("every hold needs a reason, and keeps it with who decided", () => {
  assert.equal(parseHoldReason("  no parts "), "no parts");
  for (const value of ["", " a ", "x".repeat(HOLD_REASON_MAX + 1), null, undefined, 5]) assert.equal(parseHoldReason(value), null);
  const entries = summarizeHolds([granted(0), { ...request(20, "rejected"), reason: "Lunch", decidedBy: "Sara" }], T0 + 60 * 60_000).entries;
  assert.equal(summarizeHolds([granted(0, { voiceUrl: "https://example.test/a.webm" })], T0).entries[0].voiceUrl, "https://example.test/a.webm");
  assert.deepEqual(entries.map((entry) => [entry.reason, entry.minutes, entry.decidedBy]), [["Waiting for parts", 15, null], ["Lunch", null, "Sara"]]);
});

test("an open-ended pause lasts until the higher-priority task is done", () => {
  const open = granted(0, { needsApproval: true, openEnded: true, endsAt: null, priority: "open" });
  const running = summarizeHolds([open], T0 + 90 * 60_000);
  assert.deepEqual([running.paused, running.until, running.minutes, running.priorityOpen], [true, null, 90, true]);
  const done = summarizeHolds([{ ...open, endedAt: at(40), priority: "done" }], T0 + 90 * 60_000);
  assert.deepEqual([done.paused, done.minutes, done.priorityOpen, done.needsApproval], [false, 40, false, false], "the free 15 minutes are still unused");
});

test("the Admin's pause does not use up the free 15 minutes; more time always needs approval", () => {
  assert.equal(summarizeHolds([granted(0, { byAdmin: true, priority: "done", endedAt: at(5) })], T0 + 60 * 60_000).needsApproval, false);
  const over = summarizeHolds([granted(0, { priority: "open" })], T0 + 60 * 60_000);
  assert.deepEqual([over.paused, over.priorityOpen, over.needsApproval], [false, true, true]);
});

test("a new request hides an earlier rejection", () => {
  const summary = summarizeHolds([granted(0), request(20, "rejected"), request(30, "requested")], T0 + 31 * 60_000);
  assert.deepEqual([summary.requested, summary.rejected], [true, false]);
});

test("database refusals become hold errors; anything else does not", () => {
  assert.equal(holdErrorOf("suc:on_hold"), "onHold");
  assert.equal(holdErrorOf("suc:own_request"), "ownRequest");
  assert.equal(holdErrorOf("suc:other"), null);
  assert.equal(holdErrorOf(undefined), null);
});
