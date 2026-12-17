import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEvaluationResults, DEFAULT_CRITERIA, evaluationWindows, parseCriteria, parseEvaluation, parseStarValues, resolveEvaluationWindow,
  ruleStars, scoreBuckets, type EvaluationCriteria, type TaskBucket,
} from "./evaluation";

const BRANCH_A = "00000000-0000-4000-8000-00000000000a";
const BRANCH_B = "00000000-0000-4000-8000-00000000000b";
const bucket = (patch: Partial<TaskBucket> & Pick<TaskBucket, "workerId">): TaskBucket => ({
  taskType: "standard_wash", status: "approved", rating: null, onTime: null, tasks: 1, stars: 0, starred: 0, ...patch,
});
const only = (patch: Partial<{ [K in keyof EvaluationCriteria]: Partial<EvaluationCriteria[K]> }>): EvaluationCriteria => {
  const off = Object.fromEntries(Object.entries(DEFAULT_CRITERIA).map(([key, value]) => [key, { ...value, enabled: false }]));
  return Object.fromEntries(Object.entries(off).map(([key, value]) => [key, { ...value, ...(patch as Record<string, object>)[key] }])) as unknown as EvaluationCriteria;
};

test("star values: 0–100 with up to two decimals; empty clears; every difficulty is read", () => {
  assert.deepEqual(parseStarValues({ types: { standard_wash: "0.5", deep_wash: 1.25, refueling: "" }, difficulties: { easy: "0.5", medium: 1, hard: "2" } }),
    { ok: true, value: { types: { standard_wash: 0.5, deep_wash: 1.25, refueling: null }, difficulties: { easy: 0.5, medium: 1, hard: 2 } } });
  assert.deepEqual(parseStarValues({ types: {}, difficulties: {} }), { ok: true, value: { types: {}, difficulties: { easy: null, medium: null, hard: null } } });
  for (const value of ["-1", "100.01", "1.234", "x", "1e2"]) assert.deepEqual(parseStarValues({ types: { standard_wash: value }, difficulties: {} }), { ok: false, error: "invalidStars" }, value);
  assert.deepEqual(parseStarValues({ types: { painting: "1" }, difficulties: {} }), { ok: false, error: "invalidTaskType" });
});

test("task score = type stars + difficulty stars copied at approval; only approved tasks count", () => {
  // Car washing 0.5 + hard 2 = 2.5 per task (the user's example), two tasks.
  const buckets = [bucket({ workerId: "w", tasks: 2, stars: 5, starred: 2 }), bucket({ workerId: "w", status: "pending", tasks: 3, stars: 0 }), bucket({ workerId: "w", status: "rejected" })];
  const score = scoreBuckets(buckets, only({ taskStars: { enabled: true, weight: 1 } }));
  assert.equal(score.total, 5);
  assert.deepEqual(score.parts, { taskStars: 5, volume: null, ratings: null, timeQuality: null, rules: null });
  assert.deepEqual(score.facts, { finished: 6, approved: 2, rejected: 1, averageRating: null, onTimeRate: null, approvalRate: 2 / 3 });
});

test("weights multiply each criterion; the score is their sum", () => {
  const buckets = [bucket({ workerId: "w", tasks: 10, stars: 7.5, rating: 4 }), bucket({ workerId: "w", tasks: 10, rating: 2 })];
  const score = scoreBuckets(buckets, only({ taskStars: { enabled: true, weight: 2 }, volume: { enabled: true, weight: 0.5, every: 5, stars: 1 }, ratings: { enabled: true, weight: 1 } }));
  assert.deepEqual(score.parts, { taskStars: 15, volume: 2, ratings: 3, timeQuality: null, rules: null });
  assert.equal(score.total, 20);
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

test("custom rules: every N repeats, reaching N awards once; type, on-time and rating filters", () => {
  assert.equal(ruleStars({ mode: "every", count: 5, stars: 1 }, 14), 2);
  assert.equal(ruleStars({ mode: "reach", count: 5, stars: 3 }, 14), 3);
  assert.equal(ruleStars({ mode: "reach", count: 15, stars: 3 }, 14), 0);
  const buckets = [
    bucket({ workerId: "w", taskType: "standard_wash", tasks: 11, onTime: true, rating: 5 }),
    bucket({ workerId: "w", taskType: "deep_wash", tasks: 4, onTime: false, rating: 3 }),
    bucket({ workerId: "w", taskType: "standard_wash", status: "pending", tasks: 9 }),
  ];
  const rules = [
    { measure: "approved", taskType: "standard_wash", minRating: null, mode: "every", count: 5, stars: 1 },
    { measure: "approved", taskType: null, minRating: null, mode: "reach", count: 15, stars: 2.5 },
    { measure: "onTime", taskType: null, minRating: null, mode: "every", count: 10, stars: 1 },
    { measure: "ratedAtLeast", taskType: null, minRating: 4, mode: "every", count: 11, stars: 0.5 },
  ] as const;
  const score = scoreBuckets(buckets, only({ rules: { enabled: true, weight: 1, list: rules } }));
  assert.equal(score.parts.rules, 2 + 2.5 + 1 + 0.5);
});

test("criteria: at least one scoring criterion, valid weights, rules and values", () => {
  assert.deepEqual(parseCriteria({ comparison: { enabled: true } }), { ok: false, error: "noCriteria" }, "worker comparison alone awards nothing");
  assert.deepEqual(parseCriteria({ taskStars: { enabled: true, weight: "0" } }), { ok: false, error: "invalidWeight" });
  assert.deepEqual(parseCriteria({ taskStars: { enabled: true, weight: "11" } }), { ok: false, error: "invalidWeight" });
  assert.deepEqual(parseCriteria({ volume: { enabled: true, weight: 1, every: "0", stars: 1 } }), { ok: false, error: "invalidStars" });
  assert.deepEqual(parseCriteria({ timeQuality: { enabled: true, weight: 1, onTimeStars: 0, approvalStars: 0 } }), { ok: false, error: "invalidStars" });
  assert.deepEqual(parseCriteria({ rules: { enabled: true, weight: 1, list: [] } }), { ok: false, error: "invalidRule" });
  assert.deepEqual(parseCriteria({ rules: { enabled: true, weight: 1, list: [{ measure: "ratedAtLeast", taskType: null, mode: "every", count: 5, stars: 1 }] } }), { ok: false, error: "invalidRule" }, "rating rule needs a minimum");
  assert.deepEqual(parseCriteria({ rules: { enabled: true, weight: 1, list: Array.from({ length: 21 }, () => ({ measure: "approved", mode: "every", count: 5, stars: 1 })) } }), { ok: false, error: "tooManyRules" });
  const parsed = parseCriteria({ taskStars: { enabled: true, weight: "1.5" }, ratings: { enabled: false, weight: "junk" }, rules: { enabled: true, weight: 1, list: [{ measure: "approved", taskType: "", mode: "every", count: "5", stars: "1" }] } });
  assert.ok(parsed.ok);
  assert.equal(parsed.value.taskStars.weight, 1.5);
  assert.deepEqual(parsed.value.ratings, { enabled: false, weight: 1 }, "disabled criteria keep defaults");
  assert.deepEqual(parsed.value.rules.list, [{ measure: "approved", taskType: null, minRating: null, mode: "every", count: 5, stars: 1 }]);
});

test("evaluation: name, branch, period (custom range up to 367 days) and aggregate", () => {
  const base = { name: "  تقييم   شهري ", branchId: "", period: "month", aggregate: "total", criteria: { taskStars: { enabled: true, weight: 1 } } };
  const parsed = parseEvaluation(base);
  assert.ok(parsed.ok);
  assert.equal(parsed.value.name, "تقييم شهري");
  assert.equal(parsed.value.branchId, null);
  assert.equal(parsed.value.periodStart, null, "a monthly evaluation stores no range");
  assert.deepEqual(parseEvaluation({ ...base, name: "x" }), { ok: false, error: "invalidName" });
  assert.deepEqual(parseEvaluation({ ...base, branchId: "branch-1" }), { ok: false, error: "invalidBranch" });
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
    bucket({ workerId: "a1", tasks: 6, stars: 6 }), bucket({ workerId: "a2", tasks: 2, stars: 2 }),
    bucket({ workerId: "b1", tasks: 5, stars: 5 }), bucket({ workerId: "x", tasks: 50, stars: 50 }),
  ];
  const branches = [{ id: BRANCH_A, name: "الرياض" }, { id: BRANCH_B, name: "جدة" }, { id: "00000000-0000-4000-8000-00000000000c", name: "الدمام" }];
  const criteria = only({ taskStars: { enabled: true, weight: 1 } });
  const total = buildEvaluationResults({ evaluation: { branchId: null, aggregate: "total", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(total.map((row) => [row.branchName, row.rank, row.score.total, row.activeWorkers]), [["الرياض", 1, 8, 2], ["جدة", 2, 5, 1], ["الدمام", null, 0, 0]]);
  assert.deepEqual(total[0].workers.map((worker) => [worker.name, worker.rank, worker.score.total]), [["أحمد", 1, 6], ["بدر", 2, 2], ["خالد", null, 0]]);
  const perWorker = buildEvaluationResults({ evaluation: { branchId: null, aggregate: "per_worker", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(perWorker.map((row) => [row.branchName, row.rank, row.score.total]), [["جدة", 1, 5], ["الرياض", 2, 4], ["الدمام", null, 0]], "average over active workers");
  assert.equal(perWorker[1].score.facts.approved, 8, "facts stay the branch's pooled facts");
  const one = buildEvaluationResults({ evaluation: { branchId: BRANCH_B, aggregate: "total", criteria }, branches, workers, buckets, locale: "ar" });
  assert.deepEqual(one.map((row) => row.branchId), [BRANCH_B]);
});

test("results: equal scores share a rank", () => {
  const workers = [{ id: "a", name: "أ", branchId: BRANCH_A }, { id: "b", name: "ب", branchId: BRANCH_A }, { id: "c", name: "ج", branchId: BRANCH_A }];
  const buckets = [bucket({ workerId: "a", stars: 2 }), bucket({ workerId: "b", stars: 2 }), bucket({ workerId: "c", stars: 1 })];
  const [branch] = buildEvaluationResults({ evaluation: { branchId: null, aggregate: "total", criteria: only({ taskStars: { enabled: true, weight: 1 } }) }, branches: [{ id: BRANCH_A, name: "A" }], workers, buckets, locale: "ar" });
  assert.deepEqual(branch.workers.map((worker) => worker.rank), [1, 1, 3]);
});
