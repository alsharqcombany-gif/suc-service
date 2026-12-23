import { test } from "node:test";
import assert from "node:assert/strict";
import { appealErrorOf, appealRefusal, latestAppeal, parseAppealDecision, parseAppealReason, type ReportAppeal, type WorkerAppeals } from "./model";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT = "33333333-3333-4333-8333-333333333333";
// Tuesday 2026-12-22, 10:00 Riyadh.
const NOW = Date.parse("2026-12-22T07:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const report = (patch: Partial<{ status: string; reviewedAt: string | null }> = {}) =>
  ({ id: REPORT, status: "rejected", reviewedAt: iso(NOW - DAY), ...patch });
const appeal = (patch: Partial<ReportAppeal> = {}): ReportAppeal => ({
  id: "44444444-4444-4444-8444-444444444444", reportId: REPORT, workerId: ME, status: "withdrawn", reason: "The photos show it was done",
  decisionNote: null, decidedAt: null, rereviewedAt: null, createdAt: iso(NOW - 9 * DAY), ...patch,
});
const state = (appeals: ReportAppeal[] = []): WorkerAppeals => ({ appeals });

test("any evaluation may be appealed at any time, mirroring appeal_refusal", () => {
  assert.equal(appealRefusal(report(), state()), "ok");
  assert.equal(appealRefusal(report({ status: "approved" }), state()), "ok");
  assert.equal(appealRefusal(report({ status: "pending", reviewedAt: null }), state()), "notEvaluated");
  // No time limit.
  assert.equal(appealRefusal(report({ reviewedAt: iso(NOW - 400 * DAY) }), state()), "ok");
  // An open appeal blocks the task for every credited Worker; an open one on another task does not.
  assert.equal(appealRefusal(report(), state([appeal({ status: "open", workerId: OTHER })])), "alreadyAppealed");
  assert.equal(appealRefusal(report(), state([appeal({ status: "open", reportId: OTHER })])), "ok");
  // A closed appeal never blocks a new one.
  for (const status of ["withdrawn", "kept", "modified", "reopened"] as const) {
    assert.equal(appealRefusal(report(), state([appeal({ status })])), "ok");
  }
});

test("latest appeal, and parsing", () => {
  const older = appeal({ id: "a", createdAt: iso(NOW - 5 * DAY) });
  const newer = appeal({ id: "b", createdAt: iso(NOW - DAY) });
  assert.equal(latestAppeal(state([older, newer]), REPORT)?.id, "b");
  assert.equal(latestAppeal(state([older]), OTHER), null);

  assert.equal(parseAppealReason("  too short "), null);
  assert.equal(parseAppealReason("  long enough reason  "), "long enough reason");
  assert.equal(parseAppealReason("x".repeat(1001)), null);
  assert.equal(appealErrorOf("suc:appeal_alreadyAppealed"), "alreadyAppealed");
  assert.equal(appealErrorOf("suc:appeal_unknown"), null);
  assert.equal(appealErrorOf(undefined), null);

  assert.deepEqual(parseAppealDecision({ action: "keep", note: "ok" }), { action: "keep", note: "ok" });
  assert.equal(parseAppealDecision({ action: "keep", note: " " }), null);
  assert.equal(parseAppealDecision({ action: "drop", note: "fine" }), null);
  assert.deepEqual(parseAppealDecision({ action: "modify", note: "fine", status: "approved", points: "7", stars: "" }), { action: "modify", note: "fine", status: "approved", points: 7, stars: null });
  assert.equal(parseAppealDecision({ action: "modify", note: "fine", status: "approved", points: 11 }), null);
  assert.equal(parseAppealDecision({ action: "modify", note: "fine", status: "approved", stars: 0 }), null);
  assert.equal(parseAppealDecision({ action: "modify", note: "fine", status: "rejected", points: 3 }), null);
  assert.deepEqual(parseAppealDecision({ action: "modify", note: "fine", status: "rejected" }), { action: "modify", note: "fine", status: "rejected" });
  assert.equal(parseAppealDecision({ action: "modify", note: "fine", status: "pending" }), null);
});
