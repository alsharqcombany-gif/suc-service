import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { isTaskTypeKey, type TaskType } from "../work/model";

/**
 * Branch evaluation (التقييم), Admin profile. User request 2026-12-17:
 *
 * - The Admin creates evaluations, each for one branch or every branch, with a
 *   period (monthly, quarterly, or a fixed range of days) and the criteria it
 *   uses. There is no fixed formula: every criterion the Admin enables turns
 *   the period's finished tasks into stars, multiplied by the Admin's weight;
 *   the evaluation's score is the sum.
 * - Star values per task type (fractions allowed). A task approved by
 *   Follow-up scores its type's stars, copied onto the task at approval
 *   (migration 20261217150000), so later changes never alter scores already
 *   received. Difficulty levels were removed entirely (2026-12-19).
 * - A branch is scored on all its Workers' tasks together ("total") or as the
 *   average of its Workers' own scores ("per_worker"). A Worker belongs to the
 *   branch held in their account (as on the excellence board).
 *
 * Only tasks Follow-up approved earn stars; the time & quality criterion also
 * reads tasks awaiting review (on time) and rejected tasks (approval rate).
 * Days, months and quarters are Asia/Riyadh.
 *
 * User request 2026-12-19: an evaluation covers either branches (every
 * branch, or several chosen ones) or a group of Workers the Admin picks
 * (scope "workers"), ranked together whatever their branch.
 *
 * User decisions 2026-12-19: custom rules removed. (The 0–5 daily target
 * that replaced the volume criterion then was itself replaced by task points,
 * below.)
 * Task ratings come from the rating the Admin set on the task type, or from
 * the rating Follow-up gives each task at approval; the Admin picks per
 * evaluation.
 *
 * User request 2026-12-19: the "task type stars" criterion was removed; a
 * stored `taskStars` entry is ignored. The type stars copied onto tasks at
 * approval are kept but no longer score.
 *
 * User decisions 2026-12-19 (points system, 10-star scale): the volume
 * criterion turns approved tasks into points: the Admin sets "N tasks = P
 * points" (proportional, no floor: 14 tasks at 7 = 10 earn 20), the points
 * that make one star, and a harder tier: once a Worker holds `hardFrom` stars
 * in the period, the same P points need `hardTasks` tasks. Points accumulate
 * over the period; the criterion's stars = points ÷ points per star, at most
 * 10. A branch's points and stars are the average of its Workers'.
 *
 * User decisions 2026-12-19 (Follow-up evaluates): Follow-up gives each
 * approved task 0–10 points (required on approval, `followup_rating`). With
 * `followupPoints` on, they join the same points pool (same points per star,
 * harder tier and 10-star cap). The separate "task ratings" criterion and its
 * rating source were removed; a stored `ratings` entry is ignored.
 *
 * User decisions 2026-12-19 (4th criterion): Follow-up also gives approved
 * tasks 1–10 stars (`followup_stars`); the "Follow-up stars" criterion is
 * their average over approved tasks that have them (out of 10, no minimum,
 * live during the period). What Follow-up enters for a task depends on the
 * active evaluations covering its Workers (by name, or by branch): points
 * when one adds Follow-up points to task points, stars when one uses this
 * criterion, both, or neither (`followupInputs`).
 */

export const EVALUATION_NAME_MIN = 2;
export const EVALUATION_NAME_MAX = 80;
/** Most stars any single value can award. */
export const STARS_MAX = 100;
export const WEIGHT_MAX = 10;
/** Highest task count the points criterion can name. */
export const DAILY_COUNT_MAX = 1_000;
/** The star scale of the points criterion: at most 10 stars. */
export const STAR_SCALE = 10;
/** Highest points value (points per N tasks, points per star). */
export const POINTS_MAX = 999.99;
export const EVALUATIONS_MAX = 50;
/** Most branches / Workers one evaluation can name (mirror of SQL `branch_evaluations_scope`). */
export const EVALUATION_BRANCHES_MAX = 200;
export const EVALUATION_WORKERS_MAX = 500;
/** Longest fixed range, in days (mirror of SQL `branch_evaluations_custom_period`). */
export const CUSTOM_RANGE_MAX_DAYS = 367;
export const MONTH_CHOICES = 12;
export const QUARTER_CHOICES = 8;

export const EVALUATION_PERIODS = ["month", "quarter", "custom"] as const;
export type EvaluationPeriod = (typeof EVALUATION_PERIODS)[number];
/**
 * Who an evaluation covers: branches (all, or chosen ones), chosen Workers, or chosen Drivers (user
 * request 2026-12-20). A Driver's finished work is the assigned tasks they completed and the trips they
 * ended that served no task. Follow-up does not review it, so every finished one counts as approved
 * and the criteria that need a review (Follow-up's points and stars, approval rate) do not apply.
 */
export const EVALUATION_SCOPES = ["branches", "workers", "drivers"] as const;
export type EvaluationScope = (typeof EVALUATION_SCOPES)[number];
export const EVALUATION_AGGREGATES = ["total", "per_worker"] as const;
export type EvaluationAggregate = (typeof EVALUATION_AGGREGATES)[number];

/**
 * Points for approved tasks: `tasks` tasks = `points` points (proportional);
 * `pointsPerStar` points = one star (at most STAR_SCALE); from `hardFrom`
 * stars on, the same `points` need `hardTasks` tasks (every point earned
 * there, Follow-up's included, counts `tasks / hardTasks`). With
 * `followupPoints`, Follow-up's 0–10 points per approved task are added.
 */
export type PointsRule = Readonly<{ tasks: number; points: number; pointsPerStar: number; hardFrom: number; hardTasks: number; followupPoints: boolean }>;

export type EvaluationCriteria = Readonly<{
  /** Task points accumulated over the period, as 0–10 stars. */
  volume: Readonly<{ enabled: boolean; weight: number } & PointsRule>;
  /** Average 1–10 stars Follow-up gave approved tasks. */
  stars: Readonly<{ enabled: boolean; weight: number }>;
  /** Share finished on time × onTimeStars + share approved × approvalStars. */
  timeQuality: Readonly<{ enabled: boolean; weight: number; onTimeStars: number; approvalStars: number }>;
  /** Ranks the Workers of each branch by their own score (adds no stars). */
  comparison: Readonly<{ enabled: boolean }>;
}>;

export const SCORED_CRITERIA = ["volume", "stars", "timeQuality"] as const;
export type ScoredCriterion = (typeof SCORED_CRITERIA)[number];

export type EvaluationConfig = Readonly<{
  name: string;
  scope: EvaluationScope;
  /** Scope "branches": the chosen branches; empty = every branch. Empty for scope "workers". */
  branchIds: readonly string[];
  /** Scope "workers" or "drivers": the chosen people (at least one). Empty for scope "branches". */
  workerIds: readonly string[];
  period: EvaluationPeriod;
  /** Fixed range (period "custom" only), Riyadh day keys, both inclusive. */
  periodStart: string | null;
  periodEnd: string | null;
  aggregate: EvaluationAggregate;
  criteria: EvaluationCriteria;
}>;

export type BranchEvaluation = EvaluationConfig & Readonly<{ id: string; active: boolean; updatedAt: string }>;

/** Star values of each task type (null = not set). */
export type StarValues = Readonly<{ types: Readonly<Record<TaskType, number | null>> }>;

export type EvaluationError =
  | "invalidName" | "invalidBranch" | "invalidWorkers" | "invalidPeriod" | "invalidAggregate" | "invalidCriteria" | "noCriteria"
  | "invalidWeight" | "invalidStars" | "invalidVolume" | "tooMany" | "invalidTaskType"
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

/** Star values of the types listed in `raw.types` (keys checked by the database). */
export function parseStarValues(raw: unknown): Parsed<StarValues> {
  const source = record(raw);
  const types: Record<TaskType, number | null> = {};
  for (const [key, value] of Object.entries(record(source.types))) {
    if (!isTaskTypeKey(key)) return { ok: false, error: "invalidTaskType" };
    const parsed = parseStarValue(value);
    if (!parsed.ok) return { ok: false, error: "invalidStars" };
    types[key] = parsed.value;
  }
  return { ok: true, value: { types } };
}

function parseWeight(value: unknown): number | null {
  const weight = parseDecimal(value, 0, WEIGHT_MAX);
  return weight !== null && weight > 0 ? weight : null;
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

  const fallback = DEFAULT_CRITERIA.volume;
  let volume: PointsRule = { tasks: fallback.tasks, points: fallback.points, pointsPerStar: fallback.pointsPerStar, hardFrom: fallback.hardFrom, hardTasks: fallback.hardTasks, followupPoints: false };
  if (on("volume")) {
    const tasks = parseWhole(part("volume").tasks, 1, DAILY_COUNT_MAX);
    const points = parseDecimal(part("volume").points, 0.01, POINTS_MAX);
    const pointsPerStar = parseDecimal(part("volume").pointsPerStar, 0.01, POINTS_MAX);
    const hardFrom = parseWhole(part("volume").hardFrom, 1, STAR_SCALE);
    const hardTasks = parseWhole(part("volume").hardTasks, 1, DAILY_COUNT_MAX);
    if (tasks === null || points === null || pointsPerStar === null || hardFrom === null || hardTasks === null || hardTasks < tasks) return { ok: false, error: "invalidVolume" };
    volume = { tasks, points, pointsPerStar, hardFrom, hardTasks, followupPoints: part("volume").followupPoints === true };
  }

  let timeQuality = { onTimeStars: 0, approvalStars: 0 };
  if (on("timeQuality")) {
    const onTimeStars = parseDecimal(part("timeQuality").onTimeStars, 0, STARS_MAX);
    const approvalStars = parseDecimal(part("timeQuality").approvalStars, 0, STARS_MAX);
    if (onTimeStars === null || approvalStars === null || onTimeStars + approvalStars === 0) return { ok: false, error: "invalidStars" };
    timeQuality = { onTimeStars, approvalStars };
  }

  if (!SCORED_CRITERIA.some((key) => on(key))) return { ok: false, error: "noCriteria" };
  return {
    ok: true,
    value: {
      volume: { enabled: on("volume"), weight: weights.volume!, ...volume },
      stars: { enabled: on("stars"), weight: weights.stars! },
      timeQuality: { enabled: on("timeQuality"), weight: weights.timeQuality!, ...timeQuality },
      comparison: { enabled: on("comparison") },
    },
  };
}

/** Criteria without the parts that need Follow-up's review, which Drivers' work does not get. */
function driverCriteria(raw: unknown): Record<string, unknown> {
  const source = record(raw);
  return { ...source, stars: { enabled: false }, comparison: { enabled: false }, volume: { ...record(source.volume), followupPoints: false }, timeQuality: { ...record(source.timeQuality), approvalStars: 0 } };
}

/** Validates a whole evaluation as the Admin submits it. */
export function parseEvaluation(raw: unknown): Parsed<EvaluationConfig> {
  const source = record(raw);
  const name = typeof source.name === "string" ? source.name.trim().replace(/\s+/g, " ") : "";
  if (name.length < EVALUATION_NAME_MIN || name.length > EVALUATION_NAME_MAX) return { ok: false, error: "invalidName" };
  const scope = EVALUATION_SCOPES.find((value) => value === source.scope) ?? "branches";
  const branchIds = scope === "branches" ? parseIds(source.branchIds, EVALUATION_BRANCHES_MAX) : [];
  if (branchIds === null) return { ok: false, error: "invalidBranch" };
  const workerIds = scope !== "branches" ? parseIds(source.workerIds, EVALUATION_WORKERS_MAX) : [];
  if (workerIds === null || (scope !== "branches" && workerIds.length === 0)) return { ok: false, error: "invalidWorkers" };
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
  // The branch calculation choice was removed from the form (user request 2026-12-19): new and edited
  // evaluations score a branch on all its Workers' tasks together ("total").
  const aggregate = source.aggregate === undefined ? "total" : EVALUATION_AGGREGATES.find((value) => value === source.aggregate);
  if (!aggregate) return { ok: false, error: "invalidAggregate" };
  const criteria = parseCriteria(scope === "drivers" ? driverCriteria(source.criteria) : source.criteria);
  if (!criteria.ok) return criteria;
  return { ok: true, value: { name, scope, branchIds, workerIds, period, periodStart, periodEnd, aggregate, criteria: criteria.value } };
}

/** Distinct lower-case UUIDs (at most `max`); a missing list is empty; null when any entry is invalid. */
function parseIds(value: unknown, max: number): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  if (value.some((id) => typeof id !== "string" || !UUID.test(id))) return null;
  const ids = [...new Set((value as string[]).map((id) => id.toLowerCase()))];
  return ids.length <= max ? ids : null;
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

/** Finished tasks of one Worker on one day sharing type, status, ratings and on-time state (SQL `evaluation_task_buckets`). */
export type TaskBucket = Readonly<{
  workerId: string;
  /** Asia/Riyadh day the tasks were finished, "YYYY-MM-DD". */
  day: string;
  taskType: TaskType | null;
  status: "pending" | "approved" | "rejected";
  /** The Admin's task-type rating, copied at approval. */
  rating: number | null;
  /** Follow-up's 0–10 points given at approval. */
  followupRating: number | null;
  /** Follow-up's 1–10 stars given at approval. */
  followupStars: number | null;
  /** null = no allotted time. */
  onTime: boolean | null;
  tasks: number;
  /** Sum of the type stars of the bucket's tasks that carry any. */
  stars: number;
  starred: number;
}>;

export type ScoreFacts = Readonly<{
  /** Finished tasks: awaiting review, approved or rejected. */
  finished: number;
  approved: number;
  rejected: number;
  /** Average Follow-up points (0–10) of approved tasks that have them, one decimal; null without any. */
  averageRating: number | null;
  /** Average Follow-up stars (1–10) of approved tasks that have them, two decimals; null without any. */
  averageStars: number | null;
  /** Approved tasks per worked day (days with reviewed tasks), one decimal; null without such days. */
  dailyAverage: number | null;
  /** Points criterion (null when off): the period's points and their 0–10 stars, two decimals; a branch's are its Workers' average. */
  points: number | null;
  pointStars: number | null;
  /** 0–1; null without timed tasks (or reviewed tasks). */
  onTimeRate: number | null;
  approvalRate: number | null;
}>;

/** One day of a Worker's points history (points criterion). */
export type DailyPoints = Readonly<{
  /** Asia/Riyadh day, "YYYY-MM-DD". */
  day: string;
  approved: number;
  /** Follow-up's points given that day (null when the rule does not add them). */
  followup: number | null;
  /** Points earned that day, and the period's total at its end (two decimals). */
  points: number;
  cumulative: number;
}>;

export type Score = Readonly<{
  /** Stars, two decimals. */
  total: number;
  /** Weighted stars of each criterion; null when disabled. */
  parts: Readonly<Record<ScoredCriterion, number | null>>;
  facts: ScoreFacts;
  /** A single Worker's day-by-day points, oldest first (empty for a branch or when the points criterion is off). */
  days: readonly DailyPoints[];
}>;

const round2 = (value: number) => Math.round(value * 100) / 100;
const sum = (buckets: readonly TaskBucket[], pick: (bucket: TaskBucket) => number) => buckets.reduce((total, bucket) => total + pick(bucket), 0);

/**
 * Points actually earned from `raw` points (task points + Follow-up's): in
 * full until the Worker holds `hardFrom` stars, then at `tasks / hardTasks`.
 * Order-independent, so daily points are differences of running totals.
 */
export function effectivePoints(rule: PointsRule, raw: number): number {
  const easyCap = rule.hardFrom * rule.pointsPerStar;
  return raw <= easyCap ? raw : easyCap + (raw - easyCap) * (rule.tasks / rule.hardTasks);
}

/** Points earned in a period by `approved` tasks and `followup` Follow-up points (counted only when the rule adds them). */
export function pointsFor(rule: PointsRule, approved: number, followup = 0): number {
  return effectivePoints(rule, approved * (rule.points / rule.tasks) + (rule.followupPoints ? followup : 0));
}

/** Approved tasks a Worker needs in one period to reach `stars` stars. */
export function tasksForStars(rule: PointsRule, stars: number): number {
  const rate = rule.points / rule.tasks;
  const needed = stars * rule.pointsPerStar;
  const easyCap = rule.hardFrom * rule.pointsPerStar;
  if (needed <= easyCap) return Math.ceil(needed / rate - 1e-9);
  return Math.ceil(easyCap / rate + (needed - easyCap) / (rule.points / rule.hardTasks) - 1e-9);
}

/** Stars (0–STAR_SCALE) for a period's points. */
export function starsFor(rule: PointsRule, points: number): number {
  return Math.min(STAR_SCALE, points / rule.pointsPerStar);
}

/** Follow-up's points on approved tasks (rating × tasks of each bucket that has one). */
function followupSum(buckets: readonly TaskBucket[]): number {
  return sum(buckets, (bucket) => (bucket.status === "approved" && bucket.followupRating !== null ? bucket.followupRating * bucket.tasks : 0));
}

/** One Worker's points history: every day with finished tasks, oldest first. */
export function dailyPoints(rule: PointsRule, buckets: readonly TaskBucket[]): DailyPoints[] {
  const days = new Map<string, { approved: number; followup: number }>();
  for (const bucket of buckets) {
    const day = days.get(bucket.day) ?? { approved: 0, followup: 0 };
    if (bucket.status === "approved") {
      day.approved += bucket.tasks;
      if (bucket.followupRating !== null) day.followup += bucket.followupRating * bucket.tasks;
    }
    days.set(bucket.day, day);
  }
  let approved = 0;
  let followup = 0;
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([day, counts]) => {
    const before = pointsFor(rule, approved, followup);
    approved += counts.approved;
    followup += counts.followup;
    const after = pointsFor(rule, approved, followup);
    return { day, approved: counts.approved, followup: rule.followupPoints ? counts.followup : null, points: round2(after - before), cumulative: round2(after) };
  });
}

/**
 * Approved tasks of each worked day, one entry per Worker and day. A worked
 * day has at least one reviewed (approved or rejected) task; days with only
 * tasks awaiting review are left out until Follow-up decides.
 */
function workedDays(buckets: readonly TaskBucket[]): number[] {
  const days = new Map<string, number>();
  for (const bucket of buckets) {
    if (bucket.status === "pending") continue;
    const key = `${bucket.workerId}|${bucket.day}`;
    days.set(key, (days.get(key) ?? 0) + (bucket.status === "approved" ? bucket.tasks : 0));
  }
  return [...days.values()];
}

/** Scores one set of finished tasks (one Worker, or a whole branch for "total"). */
export function scoreBuckets(buckets: readonly TaskBucket[], criteria: EvaluationCriteria): Score {
  const approved = buckets.filter((bucket) => bucket.status === "approved");
  const done = buckets.filter((bucket) => bucket.status !== "rejected");
  const approvedCount = sum(approved, (bucket) => bucket.tasks);
  const rejectedCount = sum(buckets, (bucket) => (bucket.status === "rejected" ? bucket.tasks : 0));
  const rated = approved.filter((bucket) => bucket.followupRating !== null);
  const ratedCount = sum(rated, (bucket) => bucket.tasks);
  const averageRating = ratedCount > 0 ? Math.round((followupSum(rated) / ratedCount) * 10) / 10 : null;
  const starred = approved.filter((bucket) => bucket.followupStars !== null);
  const starredCount = sum(starred, (bucket) => bucket.tasks);
  const averageStars = starredCount > 0 ? round2(sum(starred, (bucket) => bucket.followupStars! * bucket.tasks) / starredCount) : null;
  const days = workedDays(buckets);
  const dailyAverage = days.length > 0 ? Math.round((days.reduce((total, count) => total + count, 0) / days.length) * 10) / 10 : null;
  // Points per Worker (a branch's are its Workers' average, over Workers with reviewed tasks).
  const byWorker = bucketsByWorker(buckets);
  const workerPoints = [...byWorker.values()]
    .filter((own) => own.some((bucket) => bucket.status !== "pending"))
    .map((own) => pointsFor(criteria.volume, sum(own, (bucket) => (bucket.status === "approved" ? bucket.tasks : 0)), followupSum(own)));
  const points = workerPoints.length > 0 ? workerPoints.reduce((total, value) => total + value, 0) / workerPoints.length : 0;
  const pointStars = workerPoints.length > 0 ? workerPoints.reduce((total, value) => total + starsFor(criteria.volume, value), 0) / workerPoints.length : 0;
  const timedCount = sum(done, (bucket) => (bucket.onTime === null ? 0 : bucket.tasks));
  const onTimeRate = timedCount > 0 ? sum(done, (bucket) => (bucket.onTime === true ? bucket.tasks : 0)) / timedCount : null;
  const reviewed = approvedCount + rejectedCount;
  const approvalRate = reviewed > 0 ? approvedCount / reviewed : null;

  const raw: Record<ScoredCriterion, number> = {
    volume: pointStars,
    stars: averageStars ?? 0,
    timeQuality: (onTimeRate ?? 0) * criteria.timeQuality.onTimeStars + (approvalRate ?? 0) * criteria.timeQuality.approvalStars,
  };
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? round2(raw[key] * criteria[key].weight) : null])) as Record<ScoredCriterion, number | null>;
  return {
    total: round2(SCORED_CRITERIA.reduce((total, key) => total + (parts[key] ?? 0), 0)),
    parts,
    facts: {
      finished: sum(buckets, (bucket) => bucket.tasks), approved: approvedCount, rejected: rejectedCount, averageRating, averageStars, dailyAverage, onTimeRate, approvalRate,
      points: criteria.volume.enabled ? round2(points) : null,
      pointStars: criteria.volume.enabled ? round2(pointStars) : null,
    },
    days: criteria.volume.enabled && byWorker.size === 1 ? dailyPoints(criteria.volume, buckets) : [],
  };
}

/** Average of several Workers' scores (branch "per_worker"); facts are the branch's pooled facts. */
function averageScores(scores: readonly Score[], facts: ScoreFacts, criteria: EvaluationCriteria): Score {
  const mean = (pick: (score: Score) => number) => (scores.length === 0 ? 0 : round2(scores.reduce((total, score) => total + pick(score), 0) / scores.length));
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? mean((score) => score.parts[key] ?? 0) : null])) as Record<ScoredCriterion, number | null>;
  return { total: mean((score) => score.total), parts, facts, days: [] };
}

export type EvaluatedWorker = Readonly<{ id: string; name: string; branchId: string | null }>;
/** `penalty`: stars taken off the Worker's total (already out of `score.total`) for tasks not accepted in time. */
export type WorkerResult = Readonly<{ id: string; name: string; rank: number | null; score: Score; penalty: number }>;
/** A Worker of a "workers" evaluation, ranked with the whole group. */
export type GroupWorkerResult = WorkerResult & Readonly<{ branchName: string | null }>;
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

/** Stars to take off each Worker's total in the period (user request 2026-12-20: one per task they were free for but did not accept in time). */
export type StarPenalties = ReadonlyMap<string, number>;

/** A Worker's score without the penalty's stars, never below zero; the criteria and facts stay as earned. */
export function withPenalty(score: Score, penalty: number): Score {
  return penalty > 0 ? { ...score, total: Math.max(0, round2(score.total - penalty)) } : score;
}

/**
 * Scores every branch the evaluation covers (the chosen ones, or all) from the
 * period's task buckets. Tasks of Workers outside those branches are ignored.
 * Penalties lower the Workers' own totals and ranks, never their branch's score.
 */
export function buildEvaluationResults(input: Readonly<{
  evaluation: Pick<EvaluationConfig, "branchIds" | "aggregate" | "criteria">;
  branches: readonly Readonly<{ id: string; name: string }>[];
  workers: readonly EvaluatedWorker[];
  buckets: readonly TaskBucket[];
  penalties?: StarPenalties;
  locale: string;
}>): BranchResult[] {
  const { criteria } = input.evaluation;
  const chosen = new Set(input.evaluation.branchIds);
  const branches = chosen.size === 0 ? input.branches : input.branches.filter((branch) => chosen.has(branch.id));
  const byWorker = bucketsByWorker(input.buckets);

  const rows = branches.map((branch) => {
    const members = input.workers.filter((worker) => worker.branchId === branch.id);
    const workers = rankRows(
      members.map((worker) => {
        const own = byWorker.get(worker.id) ?? [];
        const penalty = input.penalties?.get(worker.id) ?? 0;
        return { id: worker.id, name: worker.name, active: own.length > 0, score: withPenalty(scoreBuckets(own, criteria), penalty), penalty };
      }),
      (a, b) => a.name.localeCompare(b.name, input.locale) || a.id.localeCompare(b.id),
    ).map((worker): WorkerResult => ({ id: worker.id, name: worker.name, rank: worker.rank, score: worker.score, penalty: worker.penalty }));
    const pooled = members.flatMap((worker) => byWorker.get(worker.id) ?? []);
    const branchTotal = { ...scoreBuckets(pooled, criteria), days: [] };
    const active = workers.filter((worker) => worker.rank !== null);
    const score = input.evaluation.aggregate === "total" ? branchTotal : averageScores(active.map((worker) => scoreBuckets(byWorker.get(worker.id) ?? [], criteria)), branchTotal.facts, criteria);
    return { branchId: branch.id, branchName: branch.name, score, activeWorkers: active.length, workers, active: pooled.length > 0 };
  });
  return rankRows(rows, (a, b) => a.branchName.localeCompare(b.branchName, input.locale) || a.branchId.localeCompare(b.branchId))
    .map((row): BranchResult => ({ branchId: row.branchId, branchName: row.branchName, rank: row.rank, score: row.score, activeWorkers: row.activeWorkers, workers: row.workers }));
}

function bucketsByWorker(buckets: readonly TaskBucket[]): Map<string, TaskBucket[]> {
  const byWorker = new Map<string, TaskBucket[]>();
  for (const bucket of buckets) {
    const own = byWorker.get(bucket.workerId);
    if (own) own.push(bucket);
    else byWorker.set(bucket.workerId, [bucket]);
  }
  return byWorker;
}

/**
 * Scores the chosen Workers of a "workers" evaluation, each on their own
 * tasks, ranked together (branch shown for reference). Chosen ids that are no
 * longer Worker accounts are left out.
 */
export function buildWorkerGroupResults(input: Readonly<{
  evaluation: Pick<EvaluationConfig, "workerIds" | "criteria">;
  branches: readonly Readonly<{ id: string; name: string }>[];
  workers: readonly EvaluatedWorker[];
  buckets: readonly TaskBucket[];
  penalties?: StarPenalties;
  locale: string;
}>): GroupWorkerResult[] {
  const chosen = new Set(input.evaluation.workerIds);
  const branchNames = new Map(input.branches.map((branch) => [branch.id, branch.name]));
  const byWorker = bucketsByWorker(input.buckets);
  return rankRows(
    input.workers.filter((worker) => chosen.has(worker.id)).map((worker) => {
      const own = byWorker.get(worker.id) ?? [];
      const penalty = input.penalties?.get(worker.id) ?? 0;
      return { ...worker, active: own.length > 0, score: withPenalty(scoreBuckets(own, input.evaluation.criteria), penalty), penalty };
    }),
    (a, b) => a.name.localeCompare(b.name, input.locale) || a.id.localeCompare(b.id),
  ).map((worker): GroupWorkerResult => ({
    id: worker.id, name: worker.name, rank: worker.rank, score: worker.score, penalty: worker.penalty,
    branchName: worker.branchId === null ? null : branchNames.get(worker.branchId) ?? null,
  }));
}

/** A new evaluation's starting values: monthly, every branch, no criterion chosen yet (the Admin picks at least one). */
export const DEFAULT_CRITERIA: EvaluationCriteria = {
  // The user's example (2026-12-19): 7 tasks = 10 points, 10 points = 1 star, from 7 stars on 15 tasks for 10 points.
  volume: { enabled: false, weight: 1, tasks: 7, points: 10, pointsPerStar: 10, hardFrom: 7, hardTasks: 15, followupPoints: false },
  timeQuality: { enabled: false, weight: 1, onTimeStars: 0, approvalStars: 0 },
  stars: { enabled: false, weight: 1 },
  comparison: { enabled: false },
};

/** What Follow-up must give a task: points (task points with Follow-up points), stars (the stars criterion), both or neither. */
export type FollowupInputs = Readonly<{ points: boolean; stars: boolean }>;

/**
 * The inputs the active evaluations covering any of `workers` (the task's
 * credited Workers) need: an evaluation covers a Worker chosen by name
 * (scope "workers") or in a covered branch (every branch, or a chosen one).
 */
export function followupInputs(
  evaluations: readonly Pick<BranchEvaluation, "active" | "scope" | "branchIds" | "workerIds" | "criteria">[],
  workers: readonly Readonly<{ id: string; branchId: string | null }>[],
): FollowupInputs {
  const covering = evaluations.filter((evaluation) => evaluation.active && evaluation.scope !== "drivers" && workers.some((worker) => evaluation.scope === "workers"
    ? evaluation.workerIds.includes(worker.id)
    : worker.branchId !== null && (evaluation.branchIds.length === 0 || evaluation.branchIds.includes(worker.branchId))));
  return {
    points: covering.some((evaluation) => evaluation.criteria.volume.enabled && evaluation.criteria.volume.followupPoints),
    stars: covering.some((evaluation) => evaluation.criteria.stars.enabled),
  };
}
