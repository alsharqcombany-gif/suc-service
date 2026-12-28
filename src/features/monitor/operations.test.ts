import { test } from "node:test";
import assert from "node:assert/strict";
import { adminDashboardSummary, branchCompletion, completionTrend } from "./admin-dashboard";
import { COMPLETION_PERIODS, completionWindows, currentResults, periodProgress, previousSlot, roleResults, trendParts, TREND_SLOTS, trendSlot, unpackOperations, type OperationCount } from "./operations";

const NOW = Date.parse("2026-12-10T09:00:00Z");
const DAY = 24 * 3_600_000;
const branches = [{ id: "b1", name: "الرياض" }, { id: "b2", name: "جدة" }];
const row = (slot: number, clean: number, issues = 0, late = 0, role = "worker", branchId = "b1"): OperationCount => ({ branchId, role, slot, clean, issues, late });

test("rate: work done with no delay or problem raises it; problems and late open work lower it", () => {
  assert.deepEqual(currentResults([row(0, 3), row(1, 1, 1)], 0, 1), { handled: 3, completed: 3, rate: 100, previousRate: 50, change: 50 });
  assert.equal(currentResults([row(0, 3, 1)], 0, 1).rate, 75);
  assert.equal(currentResults([row(0, 3, 1, 2)], 0, 1).rate, 50);
});

test("rate: no work gives no rate and no change, not 0%", () => {
  assert.deepEqual(currentResults([], 0, 1), { handled: 0, completed: 0, rate: null, previousRate: null, change: null });
  assert.equal(currentResults([row(0, 1)], 0, 1).change, null);
  assert.deepEqual(currentResults([row(0, 0, 2)], 0, 1).rate, 0);
});

test("roles: everyone's share in display order, roles without work left out, together the branch's total", () => {
  const rows = [row(0, 1, 1, 0, "driver"), row(0, 4, 0, 0, "supervisor"), row(0, 2, 0, 1, "worker"), row(1, 9, 0, 0, "carwash")];
  const roles = roleResults(rows, 0);
  assert.deepEqual(roles.map((item) => [item.role, item.completed, item.handled, item.rate]), [["supervisor", 4, 4, 100], ["worker", 2, 3, 67], ["driver", 1, 2, 50]]);
  assert.equal(roles.reduce((sum, item) => sum + item.handled, 0), currentResults(rows, 0, 1).handled);
});

// Saudi time is UTC+3; 2026-12-05 is a Saturday, and NOW is Thursday 10 December.
const riyadh = (key: string, time = "00:00") => Date.parse(`${key}T${time}:00+03:00`);

test("periods: Saturday to Friday, the calendar month and year, today counted", () => {
  assert.deepEqual(COMPLETION_PERIODS.map((period) => periodProgress(period, NOW)), [{ day: 6, days: 7 }, { day: 10, days: 31 }, { day: 344, days: 365 }]);
  // The day turns at midnight in Riyadh, not in UTC.
  assert.deepEqual(periodProgress("week", riyadh("2026-12-05")), { day: 1, days: 7 });
  assert.deepEqual(periodProgress("week", riyadh("2026-12-05") - 1), { day: 7, days: 7 });
  // Monday 28 December: Saturday, Sunday and today.
  assert.deepEqual(periodProgress("week", riyadh("2026-12-28", "12:00")), { day: 3, days: 7 });
  assert.deepEqual(periodProgress("month", riyadh("2028-02-29", "23:59")), { day: 29, days: 29 });
  assert.deepEqual(periodProgress("year", riyadh("2028-12-31", "12:00")), { day: 366, days: 366 });
  assert.deepEqual(periodProgress("year", riyadh("2027-01-01")), { day: 1, days: 365 });
});

test("a perfect branch earns the period day by day and reaches 100% only on its last day", () => {
  const rate = (day: string, clean: number, issues = 0) => branchCompletion([row(0, clean, issues)], branches, "week", riyadh(day, "12:00"))[0].rate;
  assert.deepEqual(["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map((day) => rate(day, 4)), [14, 29, 43, 57, 71, 86, 100]);
  // Half of the work with problems: half of what the days allow.
  assert.equal(rate("2026-12-07", 2, 2), 21);
  assert.equal(rate("2026-12-11", 2, 2), 50);
});

test("windows: each period so far, the one before up to the same point, and the trend parts from the start", () => {
  const windows = completionWindows(NOW);
  assert.equal(windows.length, 2 * 3 + 7 + 6 + 12);
  assert.deepEqual(windows.slice(0, 3), ["2026-12-05", "2026-12-01", "2026-01-01"].map((key) => ({ from: riyadh(key), to: NOW })));
  assert.deepEqual(windows[previousSlot("week")], { from: riyadh("2026-11-28"), to: NOW - 7 * DAY });
  assert.deepEqual(windows[previousSlot("month")], { from: riyadh("2026-11-01"), to: riyadh("2026-11-10", "12:00") });
  assert.deepEqual(windows[previousSlot("year")].from, riyadh("2025-01-01"));
  assert.deepEqual(windows[trendSlot("week", 0)], { from: riyadh("2026-12-05"), to: riyadh("2026-12-06") - 1 });
  assert.deepEqual(windows[trendSlot("week", 5)], { from: riyadh("2026-12-05"), to: NOW });
  // 31 March against February: the month before ends at its own end.
  assert.deepEqual(completionWindows(riyadh("2027-03-31", "10:00"))[previousSlot("month")], { from: riyadh("2027-02-01"), to: riyadh("2027-03-01") - 1 });
  for (const at of [NOW, riyadh("2027-01-01"), riyadh("2028-02-29")]) for (const window of completionWindows(at)) assert.ok(window.from <= window.to || window.from > at);
});

test("trend parts follow each other to the end of the period; the last one begun has today's share", () => {
  for (const period of COMPLETION_PERIODS) {
    const parts = trendParts(period, NOW);
    const { day, days } = periodProgress(period, NOW);
    assert.equal(parts.length, TREND_SLOTS[period]);
    for (let at = 1; at < parts.length; at += 1) assert.equal(parts[at].start, parts[at - 1].end + 1);
    assert.equal(parts.filter((part) => part.begun).at(-1)!.share, day / days);
  }
  assert.deepEqual(trendParts("week", NOW).map((part) => part.begun), [true, true, true, true, true, true, false]);
});

test("dashboard: each branch gets its own rate and its change against the same point of the period before", () => {
  const end = riyadh("2026-12-31", "12:00");
  const month = COMPLETION_PERIODS.indexOf("month");
  const rows = [row(month, 1, 1), row(previousSlot("month"), 3, 1), row(month, 5, 0, 0, "driver", "b2"), row(0, 7)];
  const [b1, b2] = branchCompletion(rows, branches, "month", end);
  assert.deepEqual([b1.rate, b1.previousRate, b1.change], [50, 75, -25]);
  assert.deepEqual([b2.rate, b2.change], [100, null]);
  // As good as the month before: no arrow, although this month is not over.
  assert.equal(branchCompletion([row(month, 2), row(previousSlot("month"), 3)], branches, "month", NOW)[0].change, 0);
});

test("dashboard: the branch filter scopes the rows and the trend; unread results leave both out", () => {
  const input = { vehicles: [], cards: [], centers: [], branches, now: NOW };
  const operations = [row(0, 1), ...[4, 5, 6].map((at) => row(trendSlot("week", at), 1)), row(trendSlot("week", 5), 0, 3, 0, "driver", "b2")];
  const summary = adminDashboardSummary({ ...input, operations, branchId: "b1" });
  assert.deepEqual(summary.completion?.week.map((item) => [item.branchId, item.rate]), [["b1", 86]]);
  assert.deepEqual(summary.trend?.week.map((point) => point.rate), [null, null, null, null, 71, 86, null]);
  assert.equal(completionTrend(operations, "week", NOW)[5].rate, 21);
  const unread = adminDashboardSummary({ ...input, operations: null });
  assert.equal(unread.completion, null);
  assert.equal(unread.trend, null);
});

test("unpack: reads the database's rows and refuses anything else", () => {
  assert.deepEqual(unpackOperations([["b1", "worker", 0, 3, 1, 2]]), [row(0, 3, 1, 2)]);
  assert.deepEqual(unpackOperations([]), []);
  for (const bad of [null, {}, [["b1", "worker", 0, 3, 1]], [["b1", "worker", 0, "3", 1, 2]], ["x"]]) assert.throws(() => unpackOperations(bad));
});
