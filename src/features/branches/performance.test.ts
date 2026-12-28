import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperationCount } from "../monitor/operations";
import { branchPerformance, countWorkersByBranch, performanceWindows, shownSupervisors, COMPLETION_TREND_DAYS } from "./performance";

const NOW = Date.parse("2026-12-13T09:00:00Z");
const DAY = 24 * 3_600_000;
const LAST = COMPLETION_TREND_DAYS - 1;
const PREVIOUS = COMPLETION_TREND_DAYS;
const row = (branchId: string, slot: number, clean: number, issues = 0, late = 0, role = "worker"): OperationCount => ({ branchId, role, slot, clean, issues, late });

test("windows: a rolling 30 days ending on each of the last 30 days, then the 30 days before", () => {
  const windows = performanceWindows(NOW);
  assert.equal(windows.length, COMPLETION_TREND_DAYS + 1);
  assert.deepEqual(windows[LAST], { from: NOW - 30 * DAY, to: NOW });
  assert.deepEqual(windows[0], { from: NOW - 59 * DAY, to: NOW - 29 * DAY });
  assert.deepEqual(windows[PREVIOUS], { from: NOW - 60 * DAY, to: NOW - 30 * DAY - 1 });
});

test("the last 30 days cover every role; a branch without work has no rate, not 0%", () => {
  const result = branchPerformance([row("b1", LAST, 2, 1), row("b1", LAST, 3, 0, 0, "driver"), row("b1", PREVIOUS, 1, 1), row("other", LAST, 9)], ["b1", "b2"], NOW);
  const b1 = result.get("b1")!;
  assert.deepEqual([b1.handled, b1.completed, b1.rate, b1.previousRate, b1.change], [6, 5, 83, 50, 33]);
  assert.deepEqual(b1.roles.map((item) => [item.role, item.rate]), [["worker", 67], ["driver", 100]]);
  assert.deepEqual([result.get("b2")!.rate, result.get("b2")!.change, result.get("b2")!.roles], [null, null, []]);
  assert.equal(result.get("other"), undefined, "unknown branches are ignored");
});

test("daily trend has one point per day ending now, oldest first", () => {
  const { daily } = branchPerformance([row("b1", 10, 0, 0, 1), row("b1", LAST, 1)], ["b1"], NOW).get("b1")!;
  assert.equal(daily.length, COMPLETION_TREND_DAYS);
  assert.equal(daily[0].at, NOW - LAST * DAY);
  assert.equal(daily[LAST].at, NOW);
  assert.deepEqual([daily[0].rate, daily[10].rate, daily[LAST].rate], [null, 0, 100]);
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
