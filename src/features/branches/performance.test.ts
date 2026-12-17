import { test } from "node:test";
import assert from "node:assert/strict";
import { branchPerformance, countWorkersByBranch, performanceFromCounts, shownSupervisors, COMPLETION_TREND_DAYS, type PerformanceCard } from "./performance";

const NOW = Date.parse("2026-12-13T09:00:00Z");
const DAY = 24 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const card = (branchId: string, openedDaysAgo: number, closedDaysAgo: number | null): PerformanceCard => ({
  branchId, openedAt: iso(NOW - openedDaysAgo * DAY), closedAt: closedDaysAgo === null ? null : iso(NOW - closedDaysAgo * DAY),
});

test("rolling 30-day completion counts cards handled in the window and those closed in it", () => {
  const result = branchPerformance([
    card("b1", 10, 2), // closed in window
    card("b1", 5, null), // open
    card("b1", 90, null), // opened long ago, still open: handled
    card("b1", 90, 45), // closed before the window: not handled now
    card("b2", 3, 1),
  ], ["b1", "b2", "b3"], NOW);
  const b1 = result.get("b1")!;
  assert.equal(b1.handled, 3);
  assert.equal(b1.completed, 1);
  assert.equal(b1.rate, 33);
  assert.equal(result.get("b2")!.rate, 100);
  assert.equal(result.get("b3")!.rate, null, "no cards → no rate, not 0%");
});

test("change compares with the previous 30 days; null when either has no cards", () => {
  const result = branchPerformance([
    card("b1", 50, 40), card("b1", 55, null), // previous window: 1 of 2 closed (the open one is also handled now)
    card("b1", 10, 5), card("b1", 8, 4), // current
  ], ["b1", "b2"], NOW);
  const b1 = result.get("b1")!;
  assert.equal(b1.previousRate, 50);
  assert.equal(b1.rate, 67); // 2 closed of 3 handled
  assert.equal(b1.change, 17);
  assert.equal(result.get("b2")!.change, null);
});

test("daily trend has one point per day ending now, oldest first", () => {
  const result = branchPerformance([card("b1", 20, 15)], ["b1"], NOW).get("b1")!;
  assert.equal(result.daily.length, COMPLETION_TREND_DAYS);
  assert.equal(result.daily.at(-1)!.at, NOW);
  assert.equal(result.daily[0].at, NOW - (COMPLETION_TREND_DAYS - 1) * DAY);
  // Before the card opened there is no rate; once it closed, 100%.
  assert.equal(result.daily[0].rate, null);
  assert.equal(result.daily.at(-1)!.rate, 100);
  const opened = result.daily.find((day) => day.at === NOW - 18 * DAY)!;
  assert.equal(opened.rate, 0);
});

test("ignores cards of unknown branches", () => {
  assert.equal(branchPerformance([card("other", 1, null)], ["b1"], NOW).get("other"), undefined);
});

test("shows the assigned supervisor, else the vehicle and account supervisors", () => {
  const labels = new Map([["s1", "A"], ["s2", "B"], ["s3", "C"]]);
  assert.deepEqual(shownSupervisors("s1", ["s2"], labels), ["s1"]);
  assert.deepEqual(shownSupervisors(null, ["s2", "s3", "s2", "dev"], labels), ["s2", "s3"]);
  assert.deepEqual(shownSupervisors(null, [], labels), []);
  assert.deepEqual(shownSupervisors("gone", ["s2"], labels), []);
});

test("counts only Worker accounts with a server-held branch", () => {
  const counts = countWorkersByBranch([
    { role: "worker", branchId: "b1" }, { role: "worker", branchId: "b1" }, { role: "driver", branchId: "b1" },
    { role: "supervisor", branchId: "b2" }, { role: "worker", branchId: null }, { role: null, branchId: "b1" },
  ]);
  assert.equal(counts.get("b1"), 2);
  assert.equal(counts.get("b2"), undefined);
});

test("figures from database counts equal figures from cards (branch_directory_stats, 2026-12-17)", () => {
  const cards = [card("b1", 70, 45), card("b1", 40, 10), card("b1", 20, null), card("b1", 5, 1), card("b1", 1, null), card("b1", 35, 31)];
  const fromCards = branchPerformance(cards, ["b1"], NOW).get("b1")!;
  const fromCounts = performanceFromCounts({
    daily: fromCards.daily.map(({ handled, completed }) => ({ handled, completed })),
    previous: { handled: 3, completed: 2 },
  }, NOW);
  // The previous window (60 to 30 days ago): opened 70, 40 and 35 days ago were handled; those closed 45 and 31 days ago closed in it.
  assert.equal(fromCards.previousRate, Math.round((2 / 3) * 100));
  assert.deepEqual(fromCounts, fromCards);
});

test("figures from counts: no cards gives no rate and no change", () => {
  const empty = performanceFromCounts({ daily: Array.from({ length: COMPLETION_TREND_DAYS }, () => ({ handled: 0, completed: 0 })), previous: { handled: 0, completed: 0 } }, NOW);
  assert.equal(empty.rate, null);
  assert.equal(empty.change, null);
  assert.equal(empty.daily.length, COMPLETION_TREND_DAYS);
  assert.equal(empty.daily.at(-1)?.at, NOW);
});
