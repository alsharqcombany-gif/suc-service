import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { DIFFICULTIES, isTaskTypeKey, type Difficulty, type TaskType } from "../work/model";

/**
 * Branch evaluation (التقييم), Admin profile. User request 2026-12-17:
 *
 * - The Admin creates evaluations, each for one branch or every branch, with a
 *   period (monthly, quarterly, or a fixed range of days) and the criteria it
 *   uses. There is no fixed formula: every criterion the Admin enables turns
 *   the period's finished tasks into stars, multiplied by the Admin's weight;
 *   the evaluation's score is the sum.
 * - Star values per task type and per difficulty (independent, fractions
 *   allowed). A task approved by Follow-up scores type stars + difficulty
 *   stars, copied onto the task at approval (migration 20261217150000), so
 *   later changes never alter scores already received.
 * - A branch is scored on all its Workers' tasks together ("total") or as the
 *   average of its Workers' own scores ("per_worker"). A Worker belongs to the
 *   branch held in their account (as on the excellence board).
 *
 * Only tasks Follow-up approved earn stars; the time & quality criterion also
 * reads tasks awaiting review (on time) and rejected tasks (approval rate).
 * Days, months and quarters are Asia/Riyadh.
 */

export const EVALUATION_NAME_MIN = 2;
export const EVALUATION_NAME_MAX = 80;
/** Most stars any single value can award. */
export const STARS_MAX = 100;
export const WEIGHT_MAX = 10;
export const RULES_MAX = 20;
export const RULE_COUNT_MAX = 10_000;
export const EVALUATIONS_MAX = 50;
/** Longest fixed range, in days (mirror of SQL `branch_evaluations_custom_period`). */
export const CUSTOM_RANGE_MAX_DAYS = 367;
export const MONTH_CHOICES = 12;
export const QUARTER_CHOICES = 8;

export const EVALUATION_PERIODS = ["month", "quarter", "custom"] as const;
export type EvaluationPeriod = (typeof EVALUATION_PERIODS)[number];
export const EVALUATION_AGGREGATES = ["total", "per_worker"] as const;
export type EvaluationAggregate = (typeof EVALUATION_AGGREGATES)[number];
export const RULE_MEASURES = ["approved", "onTime", "ratedAtLeast"] as const;
export type RuleMeasure = (typeof RULE_MEASURES)[number];
export const RULE_MODES = ["every", "reach"] as const;
export type RuleMode = (typeof RULE_MODES)[number];

/**
 * A custom rule: "every N" (repeats) or "reaching N" (once) tasks of a type
 * (null = any type), counting approved tasks, approved tasks finished on time,
 * or approved tasks rated at least `minRating`, awards `stars`.
 */
export type EvaluationRule = Readonly<{
  measure: RuleMeasure;
  taskType: TaskType | null;
  minRating: number | null;
  mode: RuleMode;
  count: number;
  stars: number;
}>;

export type EvaluationCriteria = Readonly<{
  /** Sum of the stars copied onto approved tasks (type + difficulty). */
  taskStars: Readonly<{ enabled: boolean; weight: number }>;
  /** Monthly task volume: every `every` approved tasks award `stars`. */
  volume: Readonly<{ enabled: boolean; weight: number; every: number; stars: number }>;
  /** Average 1–5 rating of approved, rated tasks, as stars. */
  ratings: Readonly<{ enabled: boolean; weight: number }>;
  /** Share finished on time × onTimeStars + share approved × approvalStars. */
  timeQuality: Readonly<{ enabled: boolean; weight: number; onTimeStars: number; approvalStars: number }>;
  /** Ranks the Workers of each branch by their own score (adds no stars). */
  comparison: Readonly<{ enabled: boolean }>;
  rules: Readonly<{ enabled: boolean; weight: number; list: readonly EvaluationRule[] }>;
}>;

export const SCORED_CRITERIA = ["taskStars", "volume", "ratings", "timeQuality", "rules"] as const;
export type ScoredCriterion = (typeof SCORED_CRITERIA)[number];

export type EvaluationConfig = Readonly<{
  name: string;
  /** null = every branch. */
  branchId: string | null;
  period: EvaluationPeriod;
  /** Fixed range (period "custom" only), Riyadh day keys, both inclusive. */
  periodStart: string | null;
  periodEnd: string | null;
  aggregate: EvaluationAggregate;
  criteria: EvaluationCriteria;
}>;

export type BranchEvaluation = EvaluationConfig & Readonly<{ id: string; active: boolean; updatedAt: string }>;

/** Star values of each task type (null = not set) and each difficulty. */
export type StarValues = Readonly<{ types: Readonly<Record<TaskType, number | null>>; difficulties: Readonly<Record<Difficulty, number | null>> }>;

export type EvaluationError =
  | "invalidName" | "invalidBranch" | "invalidPeriod" | "invalidAggregate" | "invalidCriteria" | "noCriteria"
  | "invalidWeight" | "invalidStars" | "invalidRule" | "tooManyRules" | "tooMany" | "invalidTaskType"
  | "notFound" | "forbidden" | "failed";

type Parsed<T> = { ok: true; value: T } | { ok: false; error: EvaluationError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL = /^\d{1,3}(?:\.\d{1,2})?$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** A number with at most two decimals from `min` to `max`; null when invalid. */
export function parseDecimal(value: unknown, min: number, max: number): number | null {
  const raw = text(value);
  if (raw === null || !DECIMAL.test(raw)) return null;
  const number = Number(raw);
  return number >= min && number <= max ? number : null;
}

function parseWhole(value: unknown, min: number, max: number): number | null {
  const raw = text(value);
  if (raw === null || !/^\d{1,6}$/.test(raw)) return null;
  const number = Number(raw);
  return number >= min && number <= max ? number : null;
}

/** A star value: 0 to STARS_MAX, at most two decimals; empty clears it (null). */
export function parseStarValue(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value === undefined || text(value) === "") return { ok: true, value: null };
  const stars = parseDecimal(value, 0, STARS_MAX);
  return stars === null ? { ok: false } : { ok: true, value: stars };
}

/** Star values of the types listed in `raw.types` (keys checked by the database) and of each difficulty. */
export function parseStarValues(raw: unknown): Parsed<StarValues> {
  const source = record(raw);
  const types: Record<TaskType, number | null> = {};
  for (const [key, value] of Object.entries(record(source.types))) {
    if (!isTaskTypeKey(key)) return { ok: false, error: "invalidTaskType" };
    const parsed = parseStarValue(value);
    if (!parsed.ok) return { ok: false, error: "invalidStars" };
    types[key] = parsed.value;
  }
  const rawDifficulties = record(source.difficulties);
  const difficulties = {} as Record<Difficulty, number | null>;
  for (const difficulty of DIFFICULTIES) {
    const parsed = parseStarValue(rawDifficulties[difficulty]);
    if (!parsed.ok) return { ok: false, error: "invalidStars" };
    difficulties[difficulty] = parsed.value;
  }
  return { ok: true, value: { types, difficulties } };
}

function parseWeight(value: unknown): number | null {
  const weight = parseDecimal(value, 0, WEIGHT_MAX);
  return weight !== null && weight > 0 ? weight : null;
}

function parseRule(raw: unknown): EvaluationRule | null {
  const source = record(raw);
  const measure = RULE_MEASURES.find((value) => value === source.measure);
  const mode = RULE_MODES.find((value) => value === source.mode);
  if (!measure || !mode) return null;
  const type = source.taskType === null || source.taskType === undefined || source.taskType === "" ? null : source.taskType;
  if (type !== null && !isTaskTypeKey(type)) return null;
  const minRating = measure === "ratedAtLeast" ? parseWhole(source.minRating, 1, 5) : null;
  if (measure === "ratedAtLeast" && minRating === null) return null;
  const count = parseWhole(source.count, 1, RULE_COUNT_MAX);
  const stars = parseDecimal(source.stars, 0, STARS_MAX);
  if (count === null || stars === null || stars === 0) return null;
  return { measure, taskType: type, minRating, mode, count, stars };
}

/**
 * Validates criteria. Disabled criteria keep no settings (stored with their
 * defaults). At least one criterion that awards stars must be enabled.
 */
export function parseCriteria(raw: unknown): Parsed<EvaluationCriteria> {
  const source = record(raw);
  const part = (key: string) => record(source[key]);
  const on = (key: string) => part(key).enabled === true;

  const weightOf = (key: string): number | null => (on(key) ? parseWeight(part(key).weight) : 1);
  const weights = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, weightOf(key)])) as Record<ScoredCriterion, number | null>;
  if (SCORED_CRITERIA.some((key) => weights[key] === null)) return { ok: false, error: "invalidWeight" };

  let volume = { every: 1, stars: 1 };
  if (on("volume")) {
    const every = parseWhole(part("volume").every, 1, RULE_COUNT_MAX);
    const stars = parseDecimal(part("volume").stars, 0, STARS_MAX);
    if (every === null || stars === null || stars === 0) return { ok: false, error: "invalidStars" };
    volume = { every, stars };
  }

  let timeQuality = { onTimeStars: 0, approvalStars: 0 };
  if (on("timeQuality")) {
    const onTimeStars = parseDecimal(part("timeQuality").onTimeStars, 0, STARS_MAX);
    const approvalStars = parseDecimal(part("timeQuality").approvalStars, 0, STARS_MAX);
    if (onTimeStars === null || approvalStars === null || onTimeStars + approvalStars === 0) return { ok: false, error: "invalidStars" };
    timeQuality = { onTimeStars, approvalStars };
  }

  const rules: EvaluationRule[] = [];
  if (on("rules")) {
    const list = Array.isArray(part("rules").list) ? (part("rules").list as unknown[]) : [];
    if (list.length === 0) return { ok: false, error: "invalidRule" };
    if (list.length > RULES_MAX) return { ok: false, error: "tooManyRules" };
    for (const item of list) {
      const rule = parseRule(item);
      if (!rule) return { ok: false, error: "invalidRule" };
      rules.push(rule);
    }
  }

  if (!SCORED_CRITERIA.some((key) => on(key))) return { ok: false, error: "noCriteria" };
  return {
    ok: true,
    value: {
      taskStars: { enabled: on("taskStars"), weight: weights.taskStars! },
      volume: { enabled: on("volume"), weight: weights.volume!, ...volume },
      ratings: { enabled: on("ratings"), weight: weights.ratings! },
      timeQuality: { enabled: on("timeQuality"), weight: weights.timeQuality!, ...timeQuality },
      comparison: { enabled: on("comparison") },
      rules: { enabled: on("rules"), weight: weights.rules!, list: rules },
    },
  };
}

/** Validates a whole evaluation as the Admin submits it. */
export function parseEvaluation(raw: unknown): Parsed<EvaluationConfig> {
  const source = record(raw);
  const name = typeof source.name === "string" ? source.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < EVALUATION_NAME_MIN || name.length > EVALUATION_NAME_MAX) return { ok: false, error: "invalidName" };
  const branch = source.branchId === null || source.branchId === undefined || source.branchId === "" ? null : source.branchId;
  if (branch !== null && (typeof branch !== "string" || !UUID.test(branch))) return { ok: false, error: "invalidBranch" };
  const period = EVALUATION_PERIODS.find((value) => value === source.period);
  if (!period) return { ok: false, error: "invalidPeriod" };
  let periodStart: string | null = null;
  let periodEnd: string | null = null;
  if (period === "custom") {
    const start = typeof source.periodStart === "string" ? riyadhDayStart(source.periodStart) : null;
    const end = typeof source.periodEnd === "string" ? riyadhDayStart(source.periodEnd) : null;
    if (start === null || end === null || start > end || (end - start) / DAY_MS > CUSTOM_RANGE_MAX_DAYS - 1) return { ok: false, error: "invalidPeriod" };
    periodStart = source.periodStart as string;
    periodEnd = source.periodEnd as string;
  }
  const aggregate = EVALUATION_AGGREGATES.find((value) => value === source.aggregate);
  if (!aggregate) return { ok: false, error: "invalidAggregate" };
  const criteria = parseCriteria(source.criteria);
  if (!criteria.ok) return criteria;
  return { ok: true, value: { name, branchId: branch === null ? null : branch.toLowerCase(), period, periodStart, periodEnd, aggregate, criteria: criteria.value } };
}

// ── Periods (Asia/Riyadh) ───────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60_000;

/** One period an evaluation can be shown for: `key` is "2026-12", "2026-Q4" or "custom". */
export type EvaluationWindow = Readonly<{ key: string; start: number; end: number }>;

function monthStart(year: number, month: number): number {
  const y = year + Math.floor((month - 1) / 12);
  const m = ((month - 1) % 12 + 12) % 12 + 1;
  return riyadhDayStart(`${y}-${String(m).padStart(2, "0")}-01`)!;
}

/** The periods offered for an evaluation, most recent first (current period included). */
export function evaluationWindows(evaluation: Pick<EvaluationConfig, "period" | "periodStart" | "periodEnd">, now: number): EvaluationWindow[] {
  if (evaluation.period === "custom") {
    const start = evaluation.periodStart ? riyadhDayStart(evaluation.periodStart) : null;
    const end = evaluation.periodEnd ? riyadhDayStart(evaluation.periodEnd) : null;
    return start === null || end === null ? [] : [{ key: "custom", start, end: end + DAY_MS }];
  }
  const [year, month] = riyadhDateKey(now).split("-").map(Number);
  if (evaluation.period === "month") {
    return Array.from({ length: MONTH_CHOICES }, (_, back) => {
      const start = monthStart(year, month - back);
      return { key: riyadhDateKey(start).slice(0, 7), start, end: monthStart(year, month - back + 1) };
    });
  }
  const quarter = Math.floor((month - 1) / 3);
  return Array.from({ length: QUARTER_CHOICES }, (_, back) => {
    const index = year * 4 + quarter - back;
    const y = Math.floor(index / 4);
    const q = index % 4;
    return { key: `${y}-Q${q + 1}`, start: monthStart(y, q * 3 + 1), end: monthStart(y, q * 3 + 4) };
  });
}

/** The requested period, or the most recent one when the key is missing or not offered. */
export function resolveEvaluationWindow(evaluation: Pick<EvaluationConfig, "period" | "periodStart" | "periodEnd">, key: unknown, now: number): EvaluationWindow | null {
  const windows = evaluationWindows(evaluation, now);
  return windows.find((window) => window.key === key) ?? windows[0] ?? null;
}

// ── Scoring ─────────────────────────────────────────────────────────────────

/** Finished tasks of one Worker sharing type, status, rating and on-time state (SQL `evaluation_task_buckets`). */
export type TaskBucket = Readonly<{
  workerId: string;
  taskType: TaskType | null;
  status: "pending" | "approved" | "rejected";
  rating: number | null;
  /** null = no allotted time. */
  onTime: boolean | null;
  tasks: number;
  /** Sum of type + difficulty stars of the bucket's tasks that carry any. */
  stars: number;
  starred: number;
}>;

export type ScoreFacts = Readonly<{
  /** Finished tasks: awaiting review, approved or rejected. */
  finished: number;
  approved: number;
  rejected: number;
  /** One decimal; null without rated tasks. */
  averageRating: number | null;
  /** 0–1; null without timed tasks (or reviewed tasks). */
  onTimeRate: number | null;
  approvalRate: number | null;
}>;

export type Score = Readonly<{
  /** Stars, two decimals. */
  total: number;
  /** Weighted stars of each criterion; null when disabled. */
  parts: Readonly<Record<ScoredCriterion, number | null>>;
  facts: ScoreFacts;
}>;

const round2 = (value: number) => Math.round(value * 100) / 100;
const sum = (buckets: readonly TaskBucket[], pick: (bucket: TaskBucket) => number) => buckets.reduce((total, bucket) => total + pick(bucket), 0);

function ruleCount(rule: EvaluationRule, approved: readonly TaskBucket[]): number {
  return sum(approved.filter((bucket) =>
    (rule.taskType === null || bucket.taskType === rule.taskType)
    && (rule.measure !== "onTime" || bucket.onTime === true)
    && (rule.measure !== "ratedAtLeast" || (bucket.rating !== null && bucket.rating >= rule.minRating!))), (bucket) => bucket.tasks);
}

/** Stars a rule awards for `count` matching tasks. */
export function ruleStars(rule: Pick<EvaluationRule, "mode" | "count" | "stars">, count: number): number {
  if (rule.mode === "every") return Math.floor(count / rule.count) * rule.stars;
  return count >= rule.count ? rule.stars : 0;
}

/** Scores one set of finished tasks (one Worker, or a whole branch for "total"). */
export function scoreBuckets(buckets: readonly TaskBucket[], criteria: EvaluationCriteria): Score {
  const approved = buckets.filter((bucket) => bucket.status === "approved");
  const done = buckets.filter((bucket) => bucket.status !== "rejected");
  const approvedCount = sum(approved, (bucket) => bucket.tasks);
  const rejectedCount = sum(buckets, (bucket) => (bucket.status === "rejected" ? bucket.tasks : 0));
  const rated = approved.filter((bucket) => bucket.rating !== null);
  const ratedCount = sum(rated, (bucket) => bucket.tasks);
  const averageRating = ratedCount > 0 ? Math.round((sum(rated, (bucket) => bucket.rating! * bucket.tasks) / ratedCount) * 10) / 10 : null;
  const timedCount = sum(done, (bucket) => (bucket.onTime === null ? 0 : bucket.tasks));
  const onTimeRate = timedCount > 0 ? sum(done, (bucket) => (bucket.onTime === true ? bucket.tasks : 0)) / timedCount : null;
  const reviewed = approvedCount + rejectedCount;
  const approvalRate = reviewed > 0 ? approvedCount / reviewed : null;

  const raw: Record<ScoredCriterion, number> = {
    taskStars: sum(approved, (bucket) => bucket.stars),
    volume: ruleStars({ mode: "every", count: criteria.volume.every, stars: criteria.volume.stars }, approvedCount),
    ratings: averageRating ?? 0,
    timeQuality: (onTimeRate ?? 0) * criteria.timeQuality.onTimeStars + (approvalRate ?? 0) * criteria.timeQuality.approvalStars,
    rules: criteria.rules.list.reduce((total, rule) => total + ruleStars(rule, ruleCount(rule, approved)), 0),
  };
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? round2(raw[key] * criteria[key].weight) : null])) as Record<ScoredCriterion, number | null>;
  return {
    total: round2(SCORED_CRITERIA.reduce((total, key) => total + (parts[key] ?? 0), 0)),
    parts,
    facts: { finished: sum(buckets, (bucket) => bucket.tasks), approved: approvedCount, rejected: rejectedCount, averageRating, onTimeRate, approvalRate },
  };
}

/** Average of several Workers' scores (branch "per_worker"); facts are the branch's pooled facts. */
function averageScores(scores: readonly Score[], facts: ScoreFacts, criteria: EvaluationCriteria): Score {
  const mean = (pick: (score: Score) => number) => (scores.length === 0 ? 0 : round2(scores.reduce((total, score) => total + pick(score), 0) / scores.length));
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? mean((score) => score.parts[key] ?? 0) : null])) as Record<ScoredCriterion, number | null>;
  return { total: mean((score) => score.total), parts, facts };
}

export type EvaluatedWorker = Readonly<{ id: string; name: string; branchId: string | null }>;
export type WorkerResult = Readonly<{ id: string; name: string; rank: number | null; score: Score }>;
export type BranchResult = Readonly<{
  branchId: string;
  branchName: string;
  /** Competition rank (1, 2, 2, 4); null without finished tasks. */
  rank: number | null;
  score: Score;
  /** Workers with finished tasks in the period. */
  activeWorkers: number;
  /** Every Worker of the branch, best first (shown when worker comparison is on). */
  workers: WorkerResult[];
}>;

function rankRows<T extends { score: Score; active: boolean }>(rows: readonly T[], tieBreak: (a: T, b: T) => number): (T & { rank: number | null })[] {
  const sorted = [...rows].sort((a, b) => Number(b.active) - Number(a.active) || b.score.total - a.score.total || tieBreak(a, b));
  let rank = 0;
  return sorted.map((row, index) => {
    if (!row.active) return { ...row, rank: null };
    const previous = sorted[index - 1];
    if (!previous || !previous.active || previous.score.total !== row.score.total) rank = index + 1;
    return { ...row, rank };
  });
}

/**
 * Scores every branch the evaluation covers (one branch, or all) from the
 * period's task buckets. Tasks of Workers outside those branches are ignored.
 */
export function buildEvaluationResults(input: Readonly<{
  evaluation: Pick<EvaluationConfig, "branchId" | "aggregate" | "criteria">;
  branches: readonly Readonly<{ id: string; name: string }>[];
  workers: readonly EvaluatedWorker[];
  buckets: readonly TaskBucket[];
  locale: string;
}>): BranchResult[] {
  const { criteria } = input.evaluation;
  const branches = input.evaluation.branchId === null ? input.branches : input.branches.filter((branch) => branch.id === input.evaluation.branchId);
  const byWorker = new Map<string, TaskBucket[]>();
  for (const bucket of input.buckets) byWorker.set(bucket.workerId, [...(byWorker.get(bucket.workerId) ?? []), bucket]);

  const rows = branches.map((branch) => {
    const members = input.workers.filter((worker) => worker.branchId === branch.id);
    const workers = rankRows(
      members.map((worker) => {
        const own = byWorker.get(worker.id) ?? [];
        return { id: worker.id, name: worker.name, active: own.length > 0, score: scoreBuckets(own, criteria) };
      }),
      (a, b) => a.name.localeCompare(b.name, input.locale) || a.id.localeCompare(b.id),
    ).map((worker): WorkerResult => ({ id: worker.id, name: worker.name, rank: worker.rank, score: worker.score }));
    const pooled = members.flatMap((worker) => byWorker.get(worker.id) ?? []);
    const branchTotal = scoreBuckets(pooled, criteria);
    const active = workers.filter((worker) => worker.rank !== null);
    const score = input.evaluation.aggregate === "total" ? branchTotal : averageScores(active.map((worker) => worker.score), branchTotal.facts, criteria);
    return { branchId: branch.id, branchName: branch.name, score, activeWorkers: active.length, workers, active: pooled.length > 0 };
  });
  return rankRows(rows, (a, b) => a.branchName.localeCompare(b.branchName, input.locale) || a.branchId.localeCompare(b.branchId))
    .map((row): BranchResult => ({ branchId: row.branchId, branchName: row.branchName, rank: row.rank, score: row.score, activeWorkers: row.activeWorkers, workers: row.workers }));
}

/** A new evaluation's starting values: monthly, every branch, task stars only. */
export const DEFAULT_CRITERIA: EvaluationCriteria = {
  taskStars: { enabled: true, weight: 1 },
  volume: { enabled: false, weight: 1, every: 1, stars: 1 },
  ratings: { enabled: false, weight: 1 },
  timeQuality: { enabled: false, weight: 1, onTimeStars: 0, approvalStars: 0 },
  comparison: { enabled: false },
  rules: { enabled: false, weight: 1, list: [] },
};
