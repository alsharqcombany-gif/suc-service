import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEvaluationResults, buildWorkerGroupResults, DEFAULT_CRITERIA, evaluationWindows, monthlyParts, parseCriteria, parseEvaluation, parseStarValues, resolveEvaluationWindow,
  dailyPoints, followupInputs, pointsFor, scoreBuckets, type EvaluationCriteria, type TaskBucket,
} from "./evaluation";

const BRANCH_A = "00000000-0000-4000-8000-00000000000a";
const BRANCH_B = "00000000-0000-4000-8000-00000000000b";
const bucket = (patch: Partial<TaskBucket> & Pick<TaskBucket, "workerId">): TaskBucket => ({
  day: "2026-12-01", taskType: "standard_wash", status: "approved", rating: null, followupRating: null, followupStars: null, onTime: null, tasks: 1, stars: 0, starred: 0, ...patch,
});
type CriteriaPatch = Partial<{ [K in keyof EvaluationCriteria]: Partial<EvaluationCriteria[K]> }>;
/** Every criterion off except those patched. */
const only = (patch: CriteriaPatch): EvaluationCriteria => {
  const result = Object.fromEntries(Object.entries(DEFAULT_CRITERIA).map(([key, value]) => {
    const own = (patch as Record<string, object | undefined>)[key];
    if (key === "taskPoints") return [key, { ...value, ...own }];
    return [key, { ...value, enabled: false, ...own }];
  }));
  return result as unknown as EvaluationCriteria;
};
/** Task points: standard wash 1 point each, no harder tier. */
const VOLUME = only({ taskPoints: { types: { standard_wash: 1 }, other: 0 }, volume: { enabled: true, hardFrom: 1000, hardShare: 100 } });

test("star values: 0–100 with up to two decimals; empty clears; only task types are read", () => {
  assert.deepEqual(parseStarValues({ types: { standard_wash: "0.5", deep_wash: 1.25, refueling: "" } }),
    { ok: true, value: { types: { standard_wash: 0.5, deep_wash: 1.25, refueling: null } } });
  assert.deepEqual(parseStarValues({ types: {}, difficulties: { easy: "1" } }), { ok: true, value: { types: {} } });
  for (const value of ["-1", "100.01", "1.234", "x", "1e2"]) assert.deepEqual(parseStarValues({ types: { standard_wash: value } }), { ok: false, error: "invalidStars" }, value);
  assert.deepEqual(parseStarValues({ types: { painting: "1" } }), { ok: false, error: "invalidTaskType" });
});

test("every criterion pays points per event, without limit (user decisions 2026-12-22)", () => {
  const criteria = only({
    taskPoints: { types: { standard_wash: 2 }, other: 0 },
    target: { enabled: true, tasks: 2, points: 10 },
    stars: { enabled: true },
    timeQuality: { enabled: true, onTimePoints: 2, approvalPoints: 1 },
    volume: { enabled: true, hardFrom: 1000, hardShare: 100 },
  });
  // 10 worked days, 8 reaching 2 approved tasks (18 in all; 16 on time); 2 rejected; Follow-up gave 9 points on 5 tasks.
  const days = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 1).padStart(2, "0")}`);
  const buckets = [
    ...days.map((day, index) => bucket({ workerId: "m", day, tasks: index < 8 ? 2 : 1, onTime: index < 8 })),
    bucket({ workerId: "m", day: days[8], status: "rejected" }), bucket({ workerId: "m", day: days[9], status: "rejected" }),
  ];
  const starred = buckets.map((entry, index) => (index === 0 ? { ...entry, followupStars: 9, tasks: 2 } : entry));
  const score = scoreBuckets([...starred, bucket({ workerId: "m", day: days[0], followupStars: 9, tasks: 3 })], criteria);
  assert.deepEqual(score.parts, { volume: 42, target: 80, stars: 45, timeQuality: 16 * 2 + 21 },
    "8 days × 10; 9 points × 5 tasks; on time 16 × 2 + approved 21 × 1; 21 washes × 2");
  assert.equal(score.earned, 220);
  assert.equal(score.total, 10, "alone, the best of their group");
  assert.deepEqual([score.facts.targetDays, score.facts.workedDays], [8, 10]);
});

test("only approved tasks earn; pending ones wait, rejected ones lower the approval share", () => {
  const buckets = [bucket({ workerId: "w", tasks: 2 }), bucket({ workerId: "w", status: "pending", tasks: 3 }), bucket({ workerId: "w", status: "rejected" })];
  const score = scoreBuckets(buckets, VOLUME);
  assert.deepEqual([score.facts.points, score.parts.volume, score.earned], [2, 2, 2], "2 approved tasks = 2 points");
  assert.equal(score.facts.approvalRate, 2 / 3);
  assert.equal(scoreBuckets([], VOLUME).total, 0, "no work: 0, never NaN");
});

test("time & quality: points per approved task on time and per approved task", () => {
  const buckets = [
    bucket({ workerId: "w", onTime: true, tasks: 3 }), bucket({ workerId: "w", onTime: false }),
    bucket({ workerId: "w", status: "pending", onTime: true }), bucket({ workerId: "w", status: "rejected", onTime: true }),
  ];
  const score = scoreBuckets(buckets, only({ timeQuality: { enabled: true, onTimePoints: 2, approvalPoints: 1 } }));
  assert.equal(score.facts.onTimeRate, 0.8, "4 of 5 finished timed tasks (rejected left out)");
  assert.equal(score.parts.timeQuality, 10, "3 on time × 2 + 4 approved × 1");
});

test("task points: per type, no ceiling, harder after the threshold, daily history", () => {
  const rule = { hardFrom: 70, hardShare: 50, followupPoints: false, followupMax: 5 };
  assert.equal(pointsFor(rule, 60), 60);
  assert.equal(pointsFor(rule, 90), 80, "70 in full, then 20 at 50%");
  assert.equal(pointsFor({ ...rule, hardShare: 100 }, 5000), 5000, "no ceiling");
  const criteria = only({ taskPoints: { types: { standard_wash: 2, deep_wash: 5 }, other: 0 }, volume: { enabled: true, ...rule } });
  const buckets = [bucket({ workerId: "w", day: "2026-12-02", tasks: 5 }), bucket({ workerId: "w", day: "2026-12-01", taskType: "deep_wash", tasks: 2 }), bucket({ workerId: "w", taskType: "refueling", tasks: 4 })];
  const score = scoreBuckets(buckets, criteria);
  assert.deepEqual([score.facts.points, score.parts.volume], [20, 20], "5 × 2 + 2 × 5 (refueling has no points)");
  assert.deepEqual(dailyPoints(criteria, buckets).map((day) => [day.day, day.approved, day.points, day.cumulative]), [["2026-12-01", 6, 10, 10], ["2026-12-02", 5, 10, 20]]);
});

test("Follow-up points: each 0–10 rating earns that tenth of the Admin's maximum", () => {
  const criteria = only({ taskPoints: { types: { standard_wash: 1 }, other: 0 }, volume: { enabled: true, hardFrom: 1000, hardShare: 100, followupPoints: true, followupMax: 5 } });
  const score = scoreBuckets([bucket({ workerId: "w", followupRating: 8, tasks: 2 })], criteria);
  assert.equal(score.facts.points, 10, "2 tasks × 1 + 2 × 8/10 × 5");
  const parsed = parseCriteria({ taskPoints: { types: { standard_wash: "1" } }, volume: { enabled: true, hardFrom: "100", hardShare: "100", followupPoints: true, followupMax: "5" } });
  assert.ok(parsed.ok);
  assert.equal(parsed.value.volume.followupMax, 5);
});

test("daily target: points per worked day reaching it; days awaiting review only are left out", () => {
  const criteria = only({ target: { enabled: true, tasks: 3, points: 10 } });
  const buckets = [
    bucket({ workerId: "w", day: "2026-12-01", tasks: 3 }), bucket({ workerId: "w", day: "2026-12-02", tasks: 2 }),
    bucket({ workerId: "w", day: "2026-12-02", status: "rejected" }), bucket({ workerId: "w", day: "2026-12-03", status: "pending", tasks: 9 }),
  ];
  const score = scoreBuckets(buckets, criteria);
  assert.deepEqual([score.facts.targetDays, score.facts.workedDays, score.parts.target], [1, 2, 10]);
  assert.deepEqual(parseCriteria({ target: { enabled: true, tasks: "0", points: "10" } }), { ok: false, error: "invalidTarget" });
  assert.deepEqual(parseCriteria({ target: { enabled: true, tasks: "7", points: "0" } }), { ok: false, error: "invalidTarget" });
});

test("Follow-up points: the 1–10 given to approved tasks, added as they are (user decision 2026-12-28)", () => {
  const buckets = [bucket({ workerId: "w", followupStars: 8, tasks: 3 }), bucket({ workerId: "w", followupStars: 4 }), bucket({ workerId: "w", status: "rejected", followupStars: null })];
  const score = scoreBuckets(buckets, only({ stars: { enabled: true } }));
  assert.equal(score.facts.averageStars, 7);
  assert.equal(score.parts.stars, 28, "8 × 3 + 4");
});

test("everyone is rated against the group's best: the most points = 10 stars (user's example)", () => {
  const criteria = only({ taskPoints: { types: { standard_wash: 2, deep_wash: 5 }, other: 0 }, volume: { enabled: true, hardFrom: 1000, hardShare: 100 } });
  const workers = [{ id: "m", name: "Mohamed", branchId: BRANCH_A }, { id: "a", name: "Ali", branchId: BRANCH_A }, { id: "s", name: "Sami", branchId: BRANCH_B }];
  // Mohamed: 5 washes at 2 = 10 points; Ali: 3 deep washes at 5 = 15; Sami: 5 washes = 10.
  const buckets = [bucket({ workerId: "m", tasks: 5 }), bucket({ workerId: "a", taskType: "deep_wash", tasks: 3 }), bucket({ workerId: "s", tasks: 5 })];
  const group = buildWorkerGroupResults({ evaluation: { workerIds: ["m", "a", "s"], criteria }, branches: [], workers, buckets, locale: "en" });
  assert.deepEqual(group.map((worker) => [worker.name, worker.rank, worker.score.earned, worker.score.total]), [["Ali", 1, 15, 10], ["Mohamed", 2, 10, 6.67], ["Sami", 2, 10, 6.67]]);
  const branches = buildEvaluationResults({ evaluation: { branchIds: [], aggregate: "total", criteria }, branches: [{ id: BRANCH_A, name: "A" }, { id: BRANCH_B, name: "B" }], workers, buckets, locale: "en" });
  assert.deepEqual(branches.map((row) => [row.branchName, row.rank, row.score.earned, row.score.total]), [["A", 1, 12.5, 10], ["B", 2, 10, 8]], "a branch: its active Workers' average");
  assert.deepEqual(parseEvaluation({ name: "Compare", period: "month", criteria: { volume: { enabled: true, hardFrom: "70", hardShare: "50" }, taskPoints: { types: { standard_wash: "0" } } } }), { ok: false, error: "invalidTaskPoints" });
});

test("competition was removed (2026-12-27): stored alone it scores the same as task points; beside them it is dropped", () => {
  const taskPoints = { types: { standard_wash: 5 }, other: 0 };
  const alone = parseCriteria({ taskPoints, comparison: { enabled: true }, volume: { enabled: false, hardFrom: 70, hardShare: 50, followupPoints: false, followupMax: 5 } });
  assert.ok(alone.ok);
  assert.equal("comparison" in alone.value, false);
  const score = scoreBuckets([bucket({ workerId: "w", tasks: 40, followupRating: 10 }), bucket({ workerId: "w", taskType: "deep_wash" })], alone.value);
  assert.deepEqual([score.parts.volume, score.earned], [200, 200], "40 × 5: past 70 points nothing is taken off, and no Follow-up points are added");
  const both = parseCriteria({ taskPoints, comparison: { enabled: true }, volume: { enabled: true, hardFrom: 70, hardShare: 50 } });
  assert.ok(both.ok);
  assert.deepEqual([both.value.volume.hardFrom, both.value.volume.hardShare], [70, 50], "the Admin's own rule is kept");
  assert.equal(scoreBuckets([bucket({ workerId: "w", tasks: 10 })], both.value).earned, 50, "counted once");
});

test("criteria stored before 2026-12-22 still load", () => {
  const parsed = parseCriteria({
    volume: { enabled: true, weight: 2, tasks: 7, points: 10.5, pointsPerStar: 10, hardFrom: 7, hardTasks: 14, followupPoints: true },
    comparison: { enabled: true, types: { standard_wash: 20 } },
    timeQuality: { enabled: true, weight: 1, onTimeStars: 5, approvalStars: 5 },
  });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.value.volume, { enabled: true, hardFrom: 70, hardShare: 50, followupPoints: true, followupMax: 10 }, "7 stars of 10 points = 70 points");
  assert.deepEqual(parsed.value.taskPoints, { types: { standard_wash: 2 }, other: 1.5 }, "20% = 2 points; 7 tasks = 10.5 points for every other type");
  assert.deepEqual(parsed.value.timeQuality, { enabled: true, onTimePoints: 1, approvalPoints: 1 });
  assert.deepEqual(parseCriteria({ ratings: { enabled: true, weight: 1 } }), { ok: false, error: "noCriteria" }, "removed criteria are ignored");
});

test("criteria: valid values", () => {
  assert.deepEqual(parseCriteria({}), { ok: false, error: "noCriteria" });
  const stored = parseCriteria({ stars: { enabled: true, points: 3 } });
  assert.deepEqual(stored.ok && stored.value.stars, { enabled: true }, "a value per star stored before 2026-12-28 is ignored");
  const volume = { enabled: true, hardFrom: "70", hardShare: "50" };
  assert.ok(parseCriteria({ volume, taskPoints: { types: { standard_wash: "2" } } }).ok);
  assert.deepEqual(parseCriteria({ volume: { ...volume, hardShare: "0" } }), { ok: false, error: "invalidVolume" });
  assert.deepEqual(parseCriteria({ volume: { ...volume, hardFrom: "0" } }), { ok: false, error: "invalidVolume" });
  assert.deepEqual(parseCriteria({ volume, taskPoints: { types: { standard_wash: "1.234" } } }), { ok: false, error: "invalidTaskPoints" });
  assert.deepEqual(parseCriteria({ volume, taskPoints: { types: { painting: "1" } } }), { ok: false, error: "invalidTaskType" });
  assert.deepEqual(parseCriteria({ timeQuality: { enabled: true, onTimePoints: 0, approvalPoints: 0 } }), { ok: false, error: "invalidStars" });
});

test("Follow-up inputs: points and/or stars from the active evaluations covering the task's Workers", () => {
  const off = only({});
  const pointsOn = { ...off, volume: { ...off.volume, enabled: true, followupPoints: true } };
  const starsOn = { ...off, stars: { ...off.stars, enabled: true } };
  const evaluation = (patch: object) => ({ active: true, scope: "branches" as const, branchIds: [] as string[], workerIds: [] as string[], criteria: off, ...patch });
  const worker = [{ id: "w1", branchId: BRANCH_A }];
  assert.deepEqual(followupInputs([], worker), { points: false, stars: false });
  assert.deepEqual(followupInputs([evaluation({ criteria: pointsOn })], worker), { points: true, stars: false });
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, branchIds: [BRANCH_B] })], worker), { points: false, stars: false }, "another branch");
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, branchIds: [BRANCH_A] }), evaluation({ criteria: pointsOn, scope: "workers", workerIds: ["w1"] })], worker), { points: true, stars: true });
  assert.deepEqual(followupInputs([evaluation({ criteria: starsOn, active: false })], worker), { points: false, stars: false }, "paused");
});

test("results: branches in scope, ranks by rating, other branches' tasks ignored, equal scores share a rank", () => {
  const workers = [
    { id: "a1", name: "أحمد", branchId: BRANCH_A }, { id: "a2", name: "بدر", branchId: BRANCH_A }, { id: "a3", name: "خالد", branchId: BRANCH_A },
    { id: "b1", name: "سعد", branchId: BRANCH_B }, { id: "x", name: "بلا فرع", branchId: null },
  ];
  const buckets = [bucket({ workerId: "a1", tasks: 6 }), bucket({ workerId: "a2", tasks: 2 }), bucket({ workerId: "b1", tasks: 5 }), bucket({ workerId: "x", tasks: 50 })];
  const branches = [{ id: BRANCH_A, name: "الرياض" }, { id: BRANCH_B, name: "جدة" }, { id: "00000000-0000-4000-8000-00000000000c", name: "الدمام" }];
  const total = buildEvaluationResults({ evaluation: { branchIds: [], aggregate: "total", criteria: VOLUME }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(total.map((row) => [row.branchName, row.rank, row.score.total, row.activeWorkers]), [["جدة", 1, 10, 1], ["الرياض", 2, 8, 2], ["الدمام", null, 0, 0]], "a branch's task points: its Workers' average (5 vs 4)");
  assert.deepEqual(total[1].workers.map((worker) => [worker.name, worker.rank, worker.score.earned, worker.score.total]), [["أحمد", 1, 6, 10], ["بدر", 2, 2, 3.33], ["خالد", null, 0, 0]]);
  const one = buildEvaluationResults({ evaluation: { branchIds: [BRANCH_B], aggregate: "total", criteria: VOLUME }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(one.map((row) => row.branchId), [BRANCH_B]);
  const tie = [bucket({ workerId: "a1", tasks: 2 }), bucket({ workerId: "a2", tasks: 2 }), bucket({ workerId: "a3", tasks: 1 })];
  const [riyadh] = buildEvaluationResults({ evaluation: { branchIds: [BRANCH_A], aggregate: "total", criteria: VOLUME }, branches, workers, buckets: tie, locale: "ar" });
  assert.deepEqual(riyadh.workers.map((worker) => worker.rank), [1, 1, 3]);
});

test("a task not accepted in time takes a star off the Worker's rating and rank, not the branch's (2026-12-20)", () => {
  const criteria = only({ stars: { enabled: true } });
  const branches = [{ id: "b", name: "B" }];
  const workers = [{ id: "w1", name: "A", branchId: "b" }, { id: "w2", name: "Z", branchId: "b" }];
  const buckets = [bucket({ workerId: "w1", followupStars: 8 }), bucket({ workerId: "w2", followupStars: 8 })];
  const evaluation = { branchIds: [], workerIds: ["w1", "w2"], aggregate: "total" as const, criteria };
  const without = buildEvaluationResults({ evaluation, branches, workers, buckets, locale: "en" });
  const result = buildEvaluationResults({ evaluation, branches, workers, buckets, penalties: new Map([["w1", 1]]), locale: "en" });
  assert.equal(result[0].score.total, without[0].score.total);
  assert.deepEqual(result[0].workers.map((worker) => [worker.id, worker.rank, worker.score.total, worker.penalty]), [["w2", 1, 10, 0], ["w1", 2, 9, 1]]);
  const group = buildWorkerGroupResults({ evaluation, branches, workers, buckets, penalties: new Map([["w1", 20]]), locale: "en" });
  assert.deepEqual(group.map((worker) => [worker.id, worker.score.total]), [["w2", 10], ["w1", 0]], "never below zero");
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
  assert.ok(parseEvaluation({ ...base, period: "year" }).ok, "annual");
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

test("annual period: the Riyadh calendar year, distinct from months, leap years included", () => {
  // 01:00 on 1 January 2027 in Riyadh is still 2026 in UTC.
  const now = Date.parse("2026-12-31T22:00:00Z");
  const annual = { period: "year", periodStart: null, periodEnd: null } as const;
  const years = evaluationWindows(annual, now);
  assert.deepEqual(years.map((window) => window.key), ["2027", "2026", "2025", "2024", "2023"]);
  assert.equal(years[1].start, Date.parse("2025-12-31T21:00:00Z"));
  assert.equal(years[1].end, Date.parse("2026-12-31T21:00:00Z"));
  assert.equal(years[1].end, years[0].start);
  const DAY = 24 * 60 * 60_000;
  assert.equal((years[1].end - years[1].start) / DAY, 365);
  assert.equal((years[3].end - years[3].start) / DAY, 366, "2024 is a leap year");
  assert.equal(resolveEvaluationWindow(annual, "2025", now)?.key, "2025");
  assert.equal(resolveEvaluationWindow(annual, "2026-12", now)?.key, "2027", "a month key is not a year");

  const parts = monthlyParts(years[1]);
  assert.equal(parts.length, 12);
  assert.equal(parts[0].start, years[1].start);
  assert.equal(parts[11].end, years[1].end);
  for (let index = 1; index < parts.length; index += 1) assert.equal(parts[index].start, parts[index - 1].end, "no gap or overlap");
  const range = evaluationWindows({ period: "custom", periodStart: "2026-01-15", periodEnd: "2026-03-10" }, now)[0];
  assert.deepEqual(monthlyParts(range).map((part) => (part.end - part.start) / DAY), [17, 28, 10]);
});

test("annual results: summed over the year against annual thresholds, history by month", () => {
  const criteria = parseCriteria({ taskPoints: { types: {}, other: 1 }, volume: { enabled: true, hardFrom: 20, hardShare: 50 } });
  assert.ok(criteria.ok);
  const bucket = (workerId: string, day: string, tasks: number): TaskBucket => ({ workerId, day, taskType: null, status: "approved", rating: null, followupRating: null, followupStars: null, onTime: null, tasks, stars: 0, starred: 0 });
  const buckets = [bucket("w1", "2026-01-01", 10), bucket("w1", "2026-01-20", 5), bucket("w1", "2026-12-31", 15), bucket("w2", "2026-06-10", 5)];
  const input = { branches: [{ id: "b1", name: "B" }], workers: [{ id: "w1", name: "A", branchId: "b1" }, { id: "w2", name: "Z", branchId: "b1" }], buckets, locale: "en" };
  const evaluation = { branchIds: [], aggregate: "total" as const, criteria: criteria.value };
  const [annual] = buildEvaluationResults({ ...input, evaluation: { ...evaluation, period: "year" } });
  const [first, second] = annual.workers;
  // 30 tasks: 20 points in full, the 10 after the yearly threshold at half.
  assert.equal(first.score.earned, 25);
  assert.equal(first.score.total, 10);
  assert.deepEqual([second.score.earned, second.score.total, second.rank], [5, 2, 2]);
  assert.deepEqual(first.score.days.map(({ day, approved, points, cumulative }) => [day, approved, points, cumulative]), [["2026-01", 15, 15, 15], ["2026-12", 15, 10, 25]]);
  // The same tasks give the same scores whatever the history's rows are.
  const [daily] = buildEvaluationResults({ ...input, evaluation: { ...evaluation, period: "month" } });
  assert.deepEqual(daily.workers.map((worker) => [worker.rank, worker.score.earned, worker.score.facts]), annual.workers.map((worker) => [worker.rank, worker.score.earned, worker.score.facts]));
  assert.equal(daily.workers[0].score.days.length, 3);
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
  const drivers = parseEvaluation({ ...base, scope: "drivers", workerIds: [worker], criteria: { ...base.criteria, stars: { enabled: true, weight: 1 }, volume: { enabled: true, hardFrom: "70", hardShare: "50", followupPoints: true }, taskPoints: { types: {}, other: "1" } } });
  assert.ok(drivers.ok);
  assert.deepEqual([drivers.value.scope, drivers.value.criteria.stars.enabled, drivers.value.criteria.volume.enabled, drivers.value.criteria.volume.followupPoints], ["drivers", false, true, false], "nobody reviews a Driver's work; task points still apply");
  assert.deepEqual(parseEvaluation({ ...base, scope: "drivers", workerIds: [] }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: [] }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers" }), { ok: false, error: "invalidWorkers" });
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: ["x"] }), { ok: false, error: "invalidWorkers" });
  const many = Array.from({ length: 501 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  assert.deepEqual(parseEvaluation({ ...base, scope: "workers", workerIds: many }), { ok: false, error: "invalidWorkers" });
  assert.ok(parseEvaluation({ ...base, scope: "workers", workerIds: many.slice(0, 500) }).ok);
});

test("points have no ceiling; the most points = 10 stars, the others their share (user's example 2026-12-22)", () => {
  const workers = [{ id: "a", name: "Ali", branchId: BRANCH_A }, { id: "m", name: "Mohamed", branchId: BRANCH_A }];
  const buckets = [bucket({ workerId: "a", tasks: 140 }), bucket({ workerId: "m", tasks: 70 })];
  const group = buildWorkerGroupResults({ evaluation: { workerIds: ["a", "m"], criteria: VOLUME }, branches: [], workers, buckets, locale: "en" });
  assert.deepEqual(group.map((worker) => [worker.name, worker.score.earned, worker.score.total]), [["Ali", 140, 10], ["Mohamed", 70, 5]]);
});

test("the same work earns the same points and rank whatever order it was done in", () => {
  const parsed = parseEvaluation({
    name: "Order", scope: "branches", branchIds: [], period: "month",
    criteria: { taskPoints: { types: { other: 3.33, refueling: 2.51, standard_wash: 0.77 }, other: 0 }, volume: { enabled: true, hardFrom: 70, hardShare: 50, followupPoints: false } },
  });
  assert.ok(parsed.ok);
  const types = ["other", "refueling", "standard_wash"];
  for (let seed = 0; seed < 500; seed += 1) {
    const work = Array.from({ length: 6 }, (_, i) => ({ taskType: types[(seed + i * (1 + (seed % 5))) % 3], tasks: 3 + ((seed * 7 + i * 5) % 12) }));
    const buckets = (workerId: string, list: typeof work): TaskBucket[] => list.map((entry, i) => ({
      workerId, day: `2026-12-0${i + 1}`, status: "approved", rating: null, followupRating: null, followupStars: null, onTime: null, stars: 0, starred: 0, ...entry,
    }));
    const [branch] = buildEvaluationResults({
      evaluation: parsed.value, branches: [{ id: "b", name: "B" }], locale: "en",
      workers: [{ id: "1", name: "A", branchId: "b" }, { id: "2", name: "C", branchId: "b" }],
      buckets: [...buckets("1", work), ...buckets("2", [...work].reverse())],
    });
    assert.deepEqual(branch.workers.map((worker) => [worker.rank, worker.score.earned]), [[1, branch.workers[0].score.earned], [1, branch.workers[0].score.earned]], `seed ${seed}`);
  }
});
