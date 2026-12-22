import { test } from "node:test";
import assert from "node:assert/strict";
import { appealErrorOf, appealRefusal, appealWeekStart, isPoorRating, latestAppeal, NO_APPEAL_RULES, parseAppealDecision, parseAppealReason, parseAppealThresholds, type AppealRules, type ReportAppeal, type WorkerAppeals } from "./model";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT = "33333333-3333-4333-8333-333333333333";
// Tuesday 2026-12-22, 10:00 Riyadh.
const NOW = Date.parse("2026-12-22T07:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const report = (patch: Partial<{ status: string; reviewedAt: string | null; followupRating: number | null; followupStars: number | null }> = {}) =>
  ({ id: REPORT, status: "rejected", reviewedAt: iso(NOW - DAY), followupRating: null, followupStars: null, ...patch });
const appeal = (patch: Partial<ReportAppeal> = {}): ReportAppeal => ({
  id: "44444444-4444-4444-8444-444444444444", reportId: REPORT, workerId: ME, status: "withdrawn", reason: "The photos show it was done",
  weekStart: "2026-12-13", appealedReviewedAt: iso(NOW - 20 * DAY), decisionNote: null, decidedAt: null, rereviewedAt: null, createdAt: iso(NOW - 9 * DAY), ...patch,
});
const state = (appeals: ReportAppeal[] = [], rules: AppealRules = { ...NO_APPEAL_RULES, pointsBelow: 5, starsBelow: 4 }): WorkerAppeals => ({ rules, appeals });

test("the appeal week starts on Sunday, Riyadh time (as appeal_week_start)", () => {
  assert.equal(appealWeekStart(NOW), "2026-12-20");
  // Saturday 23:30 Riyadh is still the week before; Sunday 00:30 Riyadh is the next week (Saturday 21:30 UTC).
  assert.equal(appealWeekStart(Date.parse("2026-12-26T20:30:00Z")), "2026-12-20");
  assert.equal(appealWeekStart(Date.parse("2026-12-26T21:30:00Z")), "2026-12-27");
});

test("which evaluations may be appealed, mirroring appeal_refusal", () => {
  assert.equal(appealRefusal(report(), state(), ME, NOW), "ok");
  assert.equal(appealRefusal(report({ status: "pending", reviewedAt: null }), state(), ME, NOW), "notEvaluated");
  // Approved: only below a threshold the Admin set.
  assert.equal(appealRefusal(report({ status: "approved", followupRating: 8, followupStars: 9 }), state(), ME, NOW), "notPoor");
  assert.equal(appealRefusal(report({ status: "approved", followupRating: 4 }), state(), ME, NOW), "ok");
  assert.equal(appealRefusal(report({ status: "approved", followupStars: 3 }), state(), ME, NOW), "ok");
  assert.equal(appealRefusal(report({ status: "approved", followupRating: 1 }), state([], NO_APPEAL_RULES), ME, NOW), "notPoor");
  // Within 7 days of the decision.
  assert.equal(appealRefusal(report({ reviewedAt: iso(NOW - 7 * DAY - 1000) }), state(), ME, NOW), "expired");
  // One appeal per decision, and an open one blocks the task for every credited Worker.
  assert.equal(appealRefusal(report(), state([appeal({ status: "open", workerId: OTHER, weekStart: "2026-12-20" })]), ME, NOW), "alreadyAppealed");
  assert.equal(appealRefusal(report(), state([appeal({ status: "kept", appealedReviewedAt: report().reviewedAt! })]), ME, NOW), "alreadyAppealed");
  // After a re-review (a new decision) the task may be appealed again, but not twice in a week.
  assert.equal(appealRefusal(report(), state([appeal({ status: "reopened" })]), ME, NOW), "ok");
  assert.equal(appealRefusal(report(), state([appeal({ status: "withdrawn", reportId: OTHER, weekStart: "2026-12-20" })]), ME, NOW), "weekly");
  // A fellow Worker's appeal this week does not use mine.
  assert.equal(appealRefusal(report(), state([appeal({ reportId: OTHER, workerId: OTHER, weekStart: "2026-12-20" })]), ME, NOW), "ok");
});

test("poor ratings, latest appeal, and parsing", () => {
  assert.equal(isPoorRating({ ...NO_APPEAL_RULES, pointsBelow: 5 }, 5, null), false);
  assert.equal(isPoorRating({ ...NO_APPEAL_RULES, pointsBelow: 5 }, 4, null), true);
  assert.equal(isPoorRating({ ...NO_APPEAL_RULES, starsBelow: 3 }, null, null), false);
  const older = appeal({ id: "a", createdAt: iso(NOW - 5 * DAY) });
  const newer = appeal({ id: "b", createdAt: iso(NOW - DAY) });
  assert.equal(latestAppeal(state([older, newer]), REPORT)?.id, "b");
  assert.equal(latestAppeal(state([older]), OTHER), null);

  assert.equal(parseAppealReason("  too short "), null);
  assert.equal(parseAppealReason("  long enough reason  "), "long enough reason");
  assert.equal(parseAppealReason("x".repeat(1001)), null);
  assert.equal(appealErrorOf("suc:appeal_weekly"), "weekly");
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

  assert.deepEqual(parseAppealThresholds("5", ""), { pointsBelow: 5, starsBelow: null });
  assert.equal(parseAppealThresholds("0", ""), undefined);
  assert.equal(parseAppealThresholds("", "1"), undefined);
  assert.deepEqual(parseAppealThresholds(null, 10), { pointsBelow: null, starsBelow: 10 });
});
