import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEvaluationResults, buildWorkerGroupResults, DEFAULT_CRITERIA, evaluationWindows, parseCriteria, parseEvaluation, parseStarValues, resolveEvaluationWindow,
  dailyPoints, followupInputs, pointsFor, scoreBuckets, starsFor, type EvaluationCriteria, type TaskBucket,
} from "./evaluation";

const BRANCH_A = "00000000-0000-4000-8000-00000000000a";
const BRANCH_B = "00000000-0000-4000-8000-00000000000b";
const bucket = (patch: Partial<TaskBucket> & Pick<TaskBucket, "workerId">): TaskBucket => ({
  day: "2026-12-01", taskType: "standard_wash", status: "approved", rating: null, followupRating: null, followupStars: null, onTime: null, tasks: 1, stars: 0, starred: 0, ...patch,
});
const only = (patch: Partial<{ [K in keyof EvaluationCriteria]: Partial<EvaluationCriteria[K]> }>): EvaluationCriteria => {
  const off = Object.fromEntries(Object.entries(DEFAULT_CRITERIA).map(([key, value]) => [key, { ...value, enabled: false }]));
  return Object.fromEntries(Object.entries(off).map(([key, value]) => [key, { ...value, ...(patch as Record<string, object>)[key] }])) as unknown as EvaluationCriteria;
};

test("star values: 0–100 with up to two decimals; empty clears; only task types are read", () => {
  assert.deepEqual(parseStarValues({ types: { standard_wash: "0.5", deep_wash: 1.25, refueling: "" } }),
    { ok: true, value: { types: { standard_wash: 0.5, deep_wash: 1.25, refueling: null } } });
  assert.deepEqual(parseStarValues({ types: {}, difficulties: { easy: "1" } }), { ok: true, value: { types: {} } });
  for (const value of ["-1", "100.01", "1.234", "x", "1e2"]) assert.deepEqual(parseStarValues({ types: { standard_wash: value } }), { ok: false, error: "invalidStars" }, value);
  assert.deepEqual(parseStarValues({ types: { painting: "1" } }), { ok: false, error: "invalidTaskType" });
});

test("only approved tasks score; type stars no longer count (criterion removed 2026-12-19)", () => {
  const buckets = [bucket({ workerId: "w", tasks: 2, stars: 5, starred: 2, rating: 4 }), bucket({ workerId: "w", status: "pending", tasks: 3, rating: 1 }), bucket({ workerId: "w", status: "rejected", rating: 1 })];
  const score = scoreBuckets(buckets, only({ volume: { enabled: true, weight: 1, tasks: 1, points: 1, pointsPerStar: 1 } }));
  assert.equal(score.total, 2, "2 approved tasks = 2 points = 2 stars");
  assert.deepEqual(score.parts, { volume: 2, stars: null, timeQuality: null });
  assert.deepEqual(score.facts, { finished: 6, approved: 2, rejected: 1, averageRating: null, averageStars: null, dailyAverage: 2, onTimeRate: null, approvalRate: 2 / 3, points: 2, pointStars: 2 });
});

test("weights multiply each criterion; the score is their sum", () => {
  // 21 approved tasks at 7 tasks = 10 points, 10 points a star: 3 stars. Every task approved: approval stars 3.
  const buckets = [bucket({ workerId: "w", tasks: 11, stars: 7.5, rating: 4 }), bucket({ workerId: "w", tasks: 10, rating: 2 })];
  const score = scoreBuckets(buckets, only({ volume: { enabled: true, weight: 0.5 }, timeQuality: { enabled: true, weight: 2, onTimeStars: 0, approvalStars: 3 } }));
  assert.deepEqual(score.parts, { volume: 1.5, stars: null, timeQuality: 6 });
  assert.equal(score.total, 7.5);
});

test("time & quality: on-time share of finished timed tasks and approval share of reviewed tasks", () => {
  const buckets = [
    bucket({ workerId: "w", onTime: true, tasks: 3 }),
    bucket({ workerId: "w", status: "pending", onTime: false, tasks: 1 }),
    bucket({ workerId: "w", status: "rejected", onTime: true, tasks: 1 }), // rejected: not on-time evidence, counts against approval
    bucket({ workerId: "w", onTime: null, tasks: 4 }),
  ];
  const score = scoreBuckets(buckets, only({ timeQuality: { enabled: true, weight: 1, onTimeStars: 4, approvalStars: 2 } }));
  assert.equal(score.facts.onTimeRate, 0.75);
  assert.equal(score.facts.approvalRate, 7 / 8);
  assert.equal(score.parts.timeQuality, 4.75);
  assert.equal(scoreBuckets([], only({ timeQuality: { enabled: true, weight: 1, onTimeStars: 4, approvalStars: 2 } })).total, 0, "no tasks: no stars, never NaN");
});

const RULE = { tasks: 7, points: 10, pointsPerStar: 10, hardFrom: 7, hardTasks: 15, followupPoints: false };
/** One task = one point = one star (no harder tier): scores equal approved tasks, at most 10. */
const ONE = only({ volume: { enabled: true, weight: 1, tasks: 1, points: 1, pointsPerStar: 1, hardFrom: 10, hardTasks: 1 } });

test("points: proportional to approved tasks, harder from the threshold, stars capped at 10", () => {
  assert.equal(pointsFor(RULE, 0), 0);
  assert.equal(pointsFor(RULE, 7), 10, "the user's example: 7 tasks = 10 points");
  assert.equal(pointsFor(RULE, 14), 20);
  assert.equal(Math.round(pointsFor(RULE, 4) * 100) / 100, 5.71, "below the target: proportional, no floor");
  assert.equal(pointsFor(RULE, 49), 70, "7 stars = 70 points at 7 tasks per 10 points");
  assert.equal(pointsFor(RULE, 64), 80, "then 15 tasks per 10 points");
  assert.equal(pointsFor(RULE, 94), 100);
  assert.equal(starsFor(RULE, 80), 8);
  assert.equal(starsFor(RULE, 135), 10, "never above 10 stars");
  assert.equal(pointsFor({ ...RULE, hardTasks: 7 }, 70), 100, "hard tasks = tasks: no harder tier");
});

test("points: accumulate over the period with a daily history; a branch averages its Workers", () => {
  const volume = only({ volume: { enabled: true, weight: 1, ...RULE } });
  const days = [
    bucket({ workerId: "w", day: "2026-12-02", tasks: 7 }),
    bucket({ workerId: "w", day: "2026-12-01", tasks: 42 }),
    bucket({ workerId: "w", day: "2026-12-02", status: "rejected", tasks: 2 }),
    bucket({ workerId: "w", day: "2026-12-03", status: "pending", tasks: 5 }),
    bucket({ workerId: "w", day: "2026-12-04", tasks: 15 }),
  ];
  const score = scoreBuckets(days, volume);
  assert.equal(score.facts.points, 80, "42 + 7 tasks = 70 points, then 15 hard tasks = 10");
  assert.equal(score.facts.pointStars, 8);
  assert.equal(score.parts.volume, 8);
  assert.deepEqual(score.days, [
    { day: "2026-12-01", approved: 42, followup: null, points: 60, cumulative: 60 },
    { day: "2026-12-02", approved: 7, followup: null, points: 10, cumulative: 70 },
    { day: "2026-12-03", approved: 0, followup: null, points: 0, cumulative: 70 },
    { day: "2026-12-04", approved: 15, followup: null, points: 10, cumulative: 80 },
  ]);
  assert.deepEqual(dailyPoints(RULE, []), []);
  // Two workers pooled in one branch: the average of their points and stars, not the sum.
  const pooled = [bucket({ workerId: "a", tasks: 7 }), bucket({ workerId: "b", tasks: 21 })];
  const branch = scoreBuckets(pooled, volume);
  assert.equal(branch.facts.points, 20);
  assert.equal(branch.parts.volume, 2);
  assert.deepEqual(branch.days, [], "no daily history for several Workers together");
  assert.equal(scoreBuckets([], volume).total, 0, "no tasks: no stars, never NaN");
  assert.equal(scoreBuckets(days, only({ timeQuality: { enabled: true, weight: 1, onTimeStars: 1, approvalStars: 1 } })).facts.points, null, "criterion off: no points");
});

test("Follow-up points (0–10 per approved task) join the same points pool when the rule adds them", () => {
  const buckets = [
    bucket({ workerId: "w", day: "2026-12-01", tasks: 7, followupRating: 10 }),
    bucket({ workerId: "w", day: "2026-12-02", tasks: 1, followupRating: null }), // no points from Follow-up: left out of their average
    bucket({ workerId: "w", day: "2026-12-02", status: "rejected", tasks: 1, followupRating: null }),
  ];
  const off = scoreBuckets(buckets, only({ volume: { enabled: true, weight: 1, ...RULE } }));
  assert.equal(off.facts.points, 11.43, "task points only: 8 tasks");
  assert.equal(off.facts.averageRating, 10, "the average is shown either way");
  const on = scoreBuckets(buckets, only({ volume: { enabled: true, weight: 1, ...RULE, followupPoints: true } }));
  // Raw 11.43 task points + 70 Follow-up points; above 70 (7 stars) points count 7/15: 70 + 11.43 × 7/15 = 75.33.
  assert.equal(on.facts.points, 75.33);
  assert.equal(on.facts.pointStars, 7.53);
  assert.deepEqual(on.days.map((day) => [day.day, day.followup, day.points, day.cumulative]), [["2026-12-01", 70, 74.67, 74.67], ["2026-12-02", 0, 0.67, 75.33]]);
  const lots = Array.from({ length: 5 }, (_, day) => bucket({ workerId: "w", day: `2026-12-0${day + 1}`, tasks: 7, followupRating: 10 }));
  assert.equal(scoreBuckets(lots, only({ volume: { enabled: true, weight: 1, ...RULE, followupPoints: true } })).facts.pointStars, 10, "never above 10 stars");
  assert.equal(pointsFor({ ...RULE, followupPoints: true }, 0, 30), 30);
  assert.equal(pointsFor(RULE, 0, 30), 0, "ignored when the rule does not add them");
});

test("Follow-up stars: average 1–10 of approved tasks that have them, weighted", () => {
  const buckets = [
    bucket({ workerId: "w", tasks: 3, followupStars: 8 }),
    bucket({ workerId: "w", tasks: 1, followupStars: 4 }),
    bucket({ workerId: "w", tasks: 2, followupStars: null }), // no stars: left out
    bucket({ workerId: "w", status: "rejected", tasks: 1, followupStars: null }),
  ];
  const score = scoreBuckets(buckets, only({ stars: { enabled: true, weight: 2 } }));
  assert.equal(score.facts.averageStars, 7, "(8×3 + 4) / 4");
  assert.deepEqual(score.parts, { volume: null, stars: 14, timeQuality: null });
  assert.equal(scoreBuckets([], only({ stars: { enabled: true, weight: 1 } })).total, 0, "no stars yet: 0, never NaN");
  assert.deepEqual(parseCriteria({ stars: { enabled: true, weight: "1.5" } }).ok, true, "the stars criterion alone is enough");
});

test("Follow-up inputs: points and/or stars from the active evaluations covering the task's Workers", () => {
  const off = { volume: { ...DEFAULT_CRITERIA.volume }, stars: { enabled: false, weight: 1 }, timeQuality: DEFAULT_CRITERIA.timeQuality, comparison: DEFAULT_CRITERIA.comparison };
  const pointsOn = { ...off, volume: { ...off.volume, enabled: true, followupPoints: true } };
  const starsOn = { ...off, stars: { enabled: true, weight: 1 } };
  const evaluation = (patch: object) => ({ active: true, scope: "branches" as const, branchIds: [] as string[], workerIds: [] as string[], criteria: off, ...patch });
  const worker = [{ id: "w1", branchId: BRANCH_A }];
  assert.deepEqual(followupInputs([], worker), { points: false, stars: false }, "no evaluation: approve without either");
  assert.deepEqual(followupInputs([evaluation({ criteria: pointsOn })], worker), { points: true, stars: false }, "every branch");
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, branchIds: [BRANCH_B] })], worker), { points: false, stars: false }, "another branch");
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, branchIds: [BRANCH_A] }), evaluation({ criteria: pointsOn, scope: "workers", workerIds: ["w1"] })], worker), { points: true, stars: true }, "branch and by name: both");
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, active: false })], worker), { points: false, stars: false }, "paused evaluations need nothing");
  assert.deepEqual(followupInputs([evaluation({ criteria: { ...pointsOn, volume: { ...pointsOn.volume, followupPoints: false } } })], worker), { points: false, stars: false }, "task points without Follow-up points");
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn })], [{ id: "x", branchId: null }]), { points: false, stars: false }, "no branch: not covered by branch evaluations");
});

test("criteria: at least one scoring criterion, valid weights, targets and values", () => {
  assert.deepEqual(parseCriteria({ comparison: { enabled: true } }), { ok: false, error: "noCriteria" }, "worker comparison alone awards nothing");
  assert.deepEqual(parseCriteria({ timeQuality: { enabled: true, weight: "0", onTimeStars: 1, approvalStars: 1 } }), { ok: false, error: "invalidWeight" });
  assert.deepEqual(parseCriteria({ timeQuality: { enabled: true, weight: "11", onTimeStars: 1, approvalStars: 1 } }), { ok: false, error: "invalidWeight" });
  assert.deepEqual(parseCriteria({ ratings: { enabled: true, weight: 1, source: "followup" } }), { ok: false, error: "noCriteria" }, "task ratings criterion no longer exists");
  assert.deepEqual(parseCriteria({ volume: { enabled: true, weight: 1, every: "5", stars: 1 } }), { ok: false, error: "invalidVolume" }, "the old shape is refused");
  const rule = { enabled: true, weight: 1, tasks: "7", points: "10", pointsPerStar: "10", hardFrom: "7", hardTasks: "15" };
  assert.deepEqual(parseCriteria({ volume: { enabled: true, weight: 1, minimum: "7", target: "10", full: "15" } }), { ok: false, error: "invalidVolume" }, "the daily-target shape is refused");
  assert.deepEqual(parseCriteria({ volume: { ...rule, tasks: "0" } }), { ok: false, error: "invalidVolume" });
  assert.deepEqual(parseCriteria({ volume: { ...rule, tasks: "7.5" } }), { ok: false, error: "invalidVolume" }, "whole tasks");
  assert.deepEqual(parseCriteria({ volume: { ...rule, points: "0" } }), { ok: false, error: "invalidVolume" });
  assert.deepEqual(parseCriteria({ volume: { ...rule, pointsPerStar: "1000" } }), { ok: false, error: "invalidVolume" });
  assert.deepEqual(parseCriteria({ volume: { ...rule, hardFrom: "11" } }), { ok: false, error: "invalidVolume" }, "the threshold is within 10 stars");
  assert.deepEqual(parseCriteria({ volume: { ...rule, hardTasks: "6" } }), { ok: false, error: "invalidVolume" }, "harder means at least as many tasks");
  assert.deepEqual(parseCriteria({ timeQuality: { enabled: true, weight: 1, onTimeStars: 0, approvalStars: 0 } }), { ok: false, error: "invalidStars" });
  assert.deepEqual(parseCriteria({ rules: { enabled: true, weight: 1, list: [] } }), { ok: false, error: "noCriteria" }, "custom rules no longer exist");
  assert.deepEqual(parseCriteria({ taskStars: { enabled: true, weight: 1 } }), { ok: false, error: "noCriteria" }, "task type stars no longer exist");
  const parsed = parseCriteria({
    taskStars: { enabled: true, weight: "1.5" }, ratings: { enabled: true, weight: "junk", source: "followup" }, timeQuality: { enabled: false, weight: "junk" },
    volume: { enabled: true, weight: 1, tasks: "7", points: "10.5", pointsPerStar: "10", hardFrom: "7", hardTasks: "15", followupPoints: true }, rules: { enabled: true, weight: 1, list: [] },
  });
  assert.ok(parsed.ok);
  assert.ok(!("taskStars" in parsed.value), "a stored task stars criterion is dropped");
  assert.ok(!("ratings" in parsed.value), "a stored task ratings criterion is dropped");
  assert.deepEqual(parsed.value.timeQuality, { enabled: false, weight: 1, onTimeStars: 0, approvalStars: 0 }, "disabled criteria keep defaults");
  assert.deepEqual(parsed.value.volume, { enabled: true, weight: 1, tasks: 7, points: 10.5, pointsPerStar: 10, hardFrom: 7, hardTasks: 15, followupPoints: true });
  assert.ok(!("rules" in parsed.value), "a stored rules criterion is dropped");
  const followup = (value: unknown) => { const result = parseCriteria({ volume: { ...rule, followupPoints: value } }); return result.ok ? result.value.volume.followupPoints : null; };
  assert.equal(followup(undefined), false, "stored before the choice existed: task points only");
  assert.equal(followup("true"), false, "only a real true");
});

test("evaluation: name, branch, period (custom range up to 367 days) and aggregate", () => {
  const base = { name: "  تقييم   شهري ", period: "month", aggregate: "total", criteria: { timeQuality: { enabled: true, weight: 1, onTimeStars: 1, approvalStars: 1 } } };
  const parsed = parseEvaluation(base);
  assert.ok(parsed.ok);
  assert.equal(parsed.value.name, "تقييم شهري");
  assert.equal(parsed.value.scope, "branches", "no scope sent: branches");
  assert.deepEqual(parsed.value.branchIds, [], "no branch chosen: every branch");
  assert.equal(parsed.value.periodStart, null, "a monthly evaluation stores no range");
  assert.deepEqual(parseEvaluation({ ...base, name: "x" }), { ok: false, error: "invalidName" });
  assert.deepEqual(parseEvaluation({ ...base, branchIds: ["branch-1"] }), { ok: false, error: "invalidBranch" });
  assert.deepEqual(parseEvaluation({ ...base, branchIds: BRANCH_A }), { ok: false, error: "invalidBranch" }, "not a list");
  assert.deepEqual(parseEvaluation({ ...base, period: "week" }), { ok: false, error: "invalidPeriod" });
  assert.deepEqual(parseEvaluation({ ...base, aggregate: "max" }), { ok: false, error: "invalidAggregate" });
  assert.ok(parseEvaluation({ ...base, period: "custom", periodStart: "2026-01-01", periodEnd: "2027-01-02" }).ok, "367 days");
  assert.deepEqual(parseEvaluation({ ...base, period: "custom", periodStart: "2026-01-01", periodEnd: "2027-01-03" }), { ok: false, error: "invalidPeriod" });
  assert.deepEqual(parseEvaluation({ ...base, period: "custom", periodStart: "2026-02-01", periodEnd: "2026-01-01" }), { ok: false, error: "invalidPeriod" });
  assert.deepEqual(parseEvaluation({ ...base, period: "custom", periodStart: "2026-02-31", periodEnd: "2026-03-01" }), { ok: false, error: "invalidPeriod" });
});

test("periods: Riyadh months and quarters, most recent first; custom range is inclusive", () => {
  // 2027-01-01 01:00 Riyadh = 2026-12-31 22:00 UTC: already January in Riyadh.
  const now = Date.parse("2026-12-31T22:00:00Z");
  const months = evaluationWindows({ period: "month", periodStart: null, periodEnd: null }, now);
  assert.equal(months.length, 12);
  assert.equal(months[0].key, "2027-01");
  assert.equal(months[0].start, Date.parse("2026-12-31T21:00:00Z"));
  assert.equal(months[1].key, "2026-12");
  assert.equal(months[1].end, months[0].start);
  assert.equal(months[11].key, "2026-02");
  const quarters = evaluationWindows({ period: "quarter", periodStart: null, periodEnd: null }, now);
  assert.deepEqual(quarters.slice(0, 3).map((window) => window.key), ["2027-Q1", "2026-Q4", "2026-Q3"]);
  assert.equal(quarters[1].start, Date.parse("2026-09-30T21:00:00Z"));
  assert.equal(quarters[1].end, quarters[0].start);
  const custom = evaluationWindows({ period: "custom", periodStart: "2026-12-01", periodEnd: "2026-12-15" }, now);
  assert.deepEqual(custom, [{ key: "custom", start: Date.parse("2026-11-30T21:00:00Z"), end: Date.parse("2026-12-15T21:00:00Z") }]);
  assert.equal(resolveEvaluationWindow({ period: "month", periodStart: null, periodEnd: null }, "2026-05", now)?.key, "2026-05");
  assert.equal(resolveEvaluationWindow({ period: "month", periodStart: null, periodEnd: null }, "2020-01", now)?.key, "2027-01", "unknown key → current period");
});

test("results: branches in scope, total vs per-worker, ranks, other branches' tasks ignored", () => {
  const workers = [
    { id: "a1", name: "أحمد", branchId: BRANCH_A }, { id: "a2", name: "بدر", branchId: BRANCH_A }, { id: "a3", name: "خالد", branchId: BRANCH_A },
    { id: "b1", name: "سعد", branchId: BRANCH_B }, { id: "x", name: "بلا فرع", branchId: null },
  ];
  const buckets = [
    bucket({ workerId: "a1", tasks: 6, rating: 5 }), bucket({ workerId: "a2", tasks: 2, rating: 2 }),
    bucket({ workerId: "b1", tasks: 5, rating: 4 }), bucket({ workerId: "x", tasks: 50, rating: 1 }),
  ];
  const branches = [{ id: BRANCH_A, name: "الرياض" }, { id: BRANCH_B, name: "جدة" }, { id: "00000000-0000-4000-8000-00000000000c", name: "الدمام" }];
  const criteria = ONE;
  const total = buildEvaluationResults({ evaluation: { branchIds: [], aggregate: "total", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(total.map((row) => [row.branchName, row.rank, row.score.total, row.activeWorkers]), [["جدة", 1, 5, 1], ["الرياض", 2, 4, 2], ["الدمام", null, 0, 0]], "a branch's points: the average of its Workers'");
  assert.deepEqual(total[1].workers.map((worker) => [worker.name, worker.rank, worker.score.total]), [["أحمد", 1, 6], ["بدر", 2, 2], ["خالد", null, 0]]);
  const perWorker = buildEvaluationResults({ evaluation: { branchIds: [], aggregate: "per_worker", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(perWorker.map((row) => [row.branchName, row.rank, row.score.total]), [["جدة", 1, 5], ["الرياض", 2, 4], ["الدمام", null, 0]], "average over active workers");
  assert.equal(perWorker[1].score.facts.approved, 8, "facts stay the branch's pooled facts");
  const one = buildEvaluationResults({ evaluation: { branchIds: [BRANCH_B], aggregate: "total", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(one.map((row) => row.branchId), [BRANCH_B]);
  const two = buildEvaluationResults({ evaluation: { branchIds: [BRANCH_B, BRANCH_A], aggregate: "total", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(two.map((row) => row.branchId), [BRANCH_B, BRANCH_A], "chosen branches, ranked (B: 5, A: 4)");
});

test("evaluation: scope of chosen branches or chosen Workers", () => {
  const base = { name: "تقييم", period: "month", aggregate: "total", criteria: { timeQuality: { enabled: true, weight: 1, onTimeStars: 1, approvalStars: 1 } } };
  const worker = "00000000-0000-4000-8000-0000000000f1";
  const branches = parseEvaluation({ ...base, scope: "branches", branchIds: [BRANCH_A, BRANCH_A.toUpperCase(), BRANCH_B], workerIds: [worker] });
  assert.ok(branches.ok);
  assert.deepEqual(branches.value.branchIds, [BRANCH_A, BRANCH_B], "distinct, lower case");
  assert.deepEqual(branches.value.workerIds, [], "Workers ignored for branch scope");
  const workers = parseEvaluation({ ...base, scope: "workers", workerIds: [worker], branchIds: [BRANCH_A] });
  assert.ok(workers.ok);
  assert.deepEqual([workers.value.scope, workers.value.workerIds, workers.value.branchIds], ["workers", [worker], []]);
  const drivers = parseEvaluation({ ...base, scope: "drivers", workerIds: [worker], criteria: { ...base.criteria, stars: { enabled: true, weight: 1 }, comparison: { enabled: true, weight: 1 } } });
  assert.ok(drivers.ok);
  assert.deepEqual([drivers.value.scope, drivers.value.criteria.stars.enabled, drivers.value.criteria.comparison.enabled], ["drivers", false, false], "nobody reviews a Driver's work");
  assert.deepEqual(parseEvaluation({ ...base, scope: "drivers", workerIds: [] }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: [] }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers" }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: ["x"] }), { ok: false, error: "invalidWorkers" });
  const many = Array.from({ length: 501 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: many }), { ok: false, error: "invalidWorkers" });
  assert.ok(parseEvaluation({ ...base, scope: "workers", workerIds: many.slice(0, 500) }).ok);
});

test("results: chosen Workers ranked together across branches", () => {
  const workers = [
    { id: "a1", name: "أحمد", branchId: BRANCH_A }, { id: "a2", name: "بدر", branchId: BRANCH_A },
    { id: "b1", name: "سعد", branchId: BRANCH_B }, { id: "x", name: "بلا فرع", branchId: null },
  ];
  const buckets = [bucket({ workerId: "a1", tasks: 3 }), bucket({ workerId: "a2", tasks: 5 }), bucket({ workerId: "b1", tasks: 5 }), bucket({ workerId: "x", tasks: 1 })];
  const rows = buildWorkerGroupResults({
    evaluation: { workerIds: ["a1", "b1", "x", "gone"], criteria: only({ volume: { enabled: true, weight: 2, tasks: 1, points: 1, pointsPerStar: 1, hardFrom: 10, hardTasks: 1 } }) },
    branches: [{ id: BRANCH_A, name: "الرياض" }, { id: BRANCH_B, name: "جدة" }], workers, buckets, locale: "ar",
  });
  assert.deepEqual(rows.map((row) => [row.name, row.branchName, row.rank, row.score.total]), [["سعد", "جدة", 1, 10], ["أحمد", "الرياض", 2, 6], ["بلا فرع", null, 3, 2]],
    "unchosen Workers and removed accounts left out");
});

test("results: equal scores share a rank", () => {
  const workers = [{ id: "a", name: "أ", branchId: BRANCH_A }, { id: "b", name: "ب", branchId: BRANCH_A }, { id: "c", name: "ج", branchId: BRANCH_A }];
  const buckets = [bucket({ workerId: "a", tasks: 2 }), bucket({ workerId: "b", tasks: 2 }), bucket({ workerId: "c", tasks: 1 })];
  const [branch] = buildEvaluationResults({ evaluation: { branchIds: [], aggregate: "total", criteria: ONE }, branches: [{ id: BRANCH_A, name: "A" }], workers, buckets, locale: "ar" });
  assert.deepEqual(branch.workers.map((worker) => worker.rank), [1, 1, 3]);
});

test("a task not accepted in time takes a star off the Worker's total and rank, not the branch's (2026-12-20)", () => {
  const criteria = { ...DEFAULT_CRITERIA, volume: { ...DEFAULT_CRITERIA.volume, enabled: false }, stars: { enabled: true, weight: 1 }, timeQuality: { ...DEFAULT_CRITERIA.timeQuality, enabled: false } };
  const branches = [{ id: "b", name: "B" }];
  const workers = [{ id: "w1", name: "A", branchId: "b" }, { id: "w2", name: "Z", branchId: "b" }];
  const buckets = [bucket({ workerId: "w1", followupStars: 8 }), bucket({ workerId: "w2", followupStars: 8 })];
  const evaluation = { branchIds: [], workerIds: ["w1", "w2"], aggregate: "total" as const, criteria };
  const without = buildEvaluationResults({ evaluation, branches, workers, buckets, locale: "en" });
  const result = buildEvaluationResults({ evaluation, branches, workers, buckets, penalties: new Map([["w1", 1]]), locale: "en" });
  assert.equal(result[0].score.total, without[0].score.total);
  assert.deepEqual(result[0].workers.map((worker) => [worker.id, worker.rank, worker.score.total, worker.penalty]), [["w2", 1, 8, 0], ["w1", 2, 7, 1]]);
  const group = buildWorkerGroupResults({ evaluation, branches, workers, buckets, penalties: new Map([["w1", 20]]), locale: "en" });
  assert.deepEqual(group.map((worker) => [worker.id, worker.score.total]), [["w2", 8], ["w1", 0]], "never below zero");
});
