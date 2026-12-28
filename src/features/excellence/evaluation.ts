import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { isTaskTypeKey, type TaskType } from "../work/model";

/**
 * Branch evaluation (التقييم), Admin Settings. User request 2026-12-17:
 *
 * - The Admin creates evaluations, each for one branch or every branch, with a
 *   period (monthly, quarterly, annual, or a fixed range of days) and the criteria it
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
 * Days, months, quarters and years are Asia/Riyadh.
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
 *
 * User decisions 2026-12-22 (points → rating out of 10): Workers earn
 * points without any limit; the best of the group (a branch's Workers, the
 * chosen Workers, or the branches) gets 10 stars and the others their share
 * of the best's points (70 of 140 = 5 stars). No criterion has points of its
 * own or a weight: every criterion pays points per event, and the Admin's
 * values are the weight. Task points: per task type (plus Follow-up's within
 * the Admin's maximum), worth `hardShare`% after `hardFrom` points. Daily
 * target: points per day reaching it. Follow-up stars: points per star.
 * Time & quality: points per approved task finished on time and per approved
 * task. A branch's points are its active Workers' average.
 *
 * User decision 2026-12-27: the "competition" criterion (task-type points
 * alone) was removed: rating everyone against the group's best is how every
 * evaluation works, over the other four criteria. An evaluation stored with
 * it is read as task points (`withoutCompetition`).
 *
 * User decision 2026-12-28: the "Follow-up stars" criterion became "Follow-up
 * points": Follow-up gives each approved task 1–10 points, which join the
 * total as they are. The Admin sets no value for it; a stored
 * `stars.points` is ignored. The key `stars` and the column
 * `followup_stars` keep their names.
 */

export const EVALUATION_NAME_MIN = 2;
export const EVALUATION_NAME_MAX = 80;
/** Most stars any single value can award. */
export const STARS_MAX = 100;
/** Highest task count the points criterion can name. */
export const DAILY_COUNT_MAX = 1_000;
/** The star scale of the points criterion: at most 10 stars. */
export const STAR_SCALE = 10;
/** Highest task-points threshold for the harder tier. */
export const HARD_FROM_MAX = 100_000;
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
export const YEAR_CHOICES = 5;

/** `year` (user request 2026-12-24): the calendar year, 1 January to 31 December. */
export const EVALUATION_PERIODS = ["month", "quarter", "year", "custom"] as const;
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
 * Points of each task type (user decisions 2026-12-22), for "task points":
 * every approved task of a type earns its points;
 * `other` is what a type without its own value earns (and a Driver's trip,
 * which has no type). 0 = earns nothing.
 */
export type TaskPointsTable = Readonly<{ types: Readonly<Record<TaskType, number>>; other: number }>;

/**
 * Task points rule: the period's table points (plus Follow-up's when on)
 * count in full up to `hardFrom` points, then `hardShare`% (harder to earn).
 * Follow-up rates each approved task 0–10; it earns that tenth of
 * `followupMax` points (8 of 10 at 5 = 4). No ceiling.
 */
export type PointsRule = Readonly<{ hardFrom: number; hardShare: number; followupPoints: boolean; followupMax: number }>;

/** Every criterion is on or off; what it pays is in its own values. */
type On = Readonly<{ enabled: boolean }>;

export type EvaluationCriteria = Readonly<{
  taskPoints: TaskPointsTable;
  /** Task points over the period, without ceiling. */
  volume: On & PointsRule;
  /** Daily target: `points` for every worked day with at least `tasks` approved tasks. */
  target: On & Readonly<{ tasks: number; points: number }>;
  /** Follow-up's points: the 1–10 it gave each approved task, added as they are. */
  stars: On;
  /** Points per approved task finished on time, and per approved task (Follow-up accepted it). */
  timeQuality: On & Readonly<{ onTimePoints: number; approvalPoints: number }>;
}>;

export const SCORED_CRITERIA = ["volume", "target", "stars", "timeQuality"] as const;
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
  | "invalidStars" | "invalidVolume" | "invalidPoints" | "invalidTaskPoints" | "invalidTarget" | "tooMany" | "invalidTaskType"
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

/**
 * Validates criteria. Disabled criteria keep no settings (stored with their
 * defaults). At least one criterion must be on with points above zero.
 * Criteria stored before 2026-12-22 (no `full`, "N tasks = P points",
 * comparison percentages) are read in the new shape with the same meaning.
 */
export function parseCriteria(raw: unknown): Parsed<EvaluationCriteria> {
  const source = withoutCompetition(record(raw));
  const part = (key: string) => record(source[key]);
  const on = (key: string) => part(key).enabled === true;
  const legacyVolume = part("volume").tasks !== undefined;

  if (!SCORED_CRITERIA.some((key) => on(key))) return { ok: false, error: "noCriteria" };
  /** A points value of a criterion: 0.01 to POINTS_MAX; `fallback` when not sent (criteria stored before 2026-12-22). */
  const pointsOf = (key: string, field: string, fallback: number, min = 0.01) => (part(key)[field] === undefined ? fallback : parseDecimal(part(key)[field], min, POINTS_MAX));

  // Points of each task type (empty and zero values dropped).
  const types: Record<TaskType, number> = {};
  let other = 0;
  if (on("volume")) {
    const table = record(source.taskPoints);
    const legacyShares = source.taskPoints === undefined ? record(part("comparison").types) : {};
    for (const [key, value] of Object.entries({ ...Object.fromEntries(Object.entries(legacyShares).map(([type, share]) => [type, Number(share) / 10])), ...record(table.types) })) {
      if (!isTaskTypeKey(key)) return { ok: false, error: "invalidTaskType" };
      if (value === null || value === undefined || text(value) === "") continue;
      const points = parseDecimal(typeof value === "number" ? round2(value) : value, 0, POINTS_MAX);
      if (points === null) return { ok: false, error: "invalidTaskPoints" };
      if (points > 0) types[key] = points;
    }
    const legacyOther = legacyVolume ? round2(Number(part("volume").points) / Number(part("volume").tasks)) : 0;
    const parsedOther = table.other === undefined || text(table.other) === "" ? legacyOther : parseDecimal(table.other, 0, POINTS_MAX);
    if (parsedOther === null || !Number.isFinite(parsedOther)) return { ok: false, error: "invalidTaskPoints" };
    other = parsedOther;
  }

  const fallback = DEFAULT_CRITERIA.volume;
  let volume: PointsRule = { hardFrom: fallback.hardFrom, hardShare: fallback.hardShare, followupPoints: false, followupMax: fallback.followupMax };
  if (on("volume")) {
    const v = part("volume");
    // Stored before unlimited points: the threshold was in stars of `pointsPerStar` points.
    const perStar = v.pointsPerStar === undefined ? 1 : parseDecimal(v.pointsPerStar, 0.01, POINTS_MAX);
    const threshold = parseWhole(v.hardFrom, 1, HARD_FROM_MAX);
    const hardFrom = perStar === null || threshold === null ? null : round2(threshold * perStar);
    const hardShare = legacyVolume && v.hardShare === undefined
      ? Math.max(1, Math.min(100, Math.round((Number(v.tasks) / Number(v.hardTasks)) * 100)))
      : parseDecimal(v.hardShare, 1, 100);
    const followupPoints = v.followupPoints === true;
    const followupMax = !followupPoints ? fallback.followupMax : v.followupMax === undefined ? 10 : parseDecimal(v.followupMax, 0.01, POINTS_MAX);
    if (hardFrom === null || hardShare === null || !Number.isFinite(hardShare) || followupMax === null) return { ok: false, error: "invalidVolume" };
    volume = { hardFrom, hardShare, followupPoints, followupMax };
  }

  let target = { tasks: DEFAULT_CRITERIA.target.tasks, points: DEFAULT_CRITERIA.target.points };
  if (on("target")) {
    const tasks = parseWhole(part("target").tasks, 1, DAILY_COUNT_MAX);
    const points = pointsOf("target", "points", DEFAULT_CRITERIA.target.points);
    if (tasks === null || points === null) return { ok: false, error: "invalidTarget" };
    target = { tasks, points };
  }

  let timeQuality = { onTimePoints: 0, approvalPoints: 0 };
  if (on("timeQuality")) {
    const onTimePoints = pointsOf("timeQuality", "onTimePoints", 1, 0);
    const approvalPoints = pointsOf("timeQuality", "approvalPoints", 1, 0);
    if (onTimePoints === null || approvalPoints === null || onTimePoints + approvalPoints === 0) return { ok: false, error: "invalidStars" };
    timeQuality = { onTimePoints, approvalPoints };
  }

  return {
    ok: true,
    value: {
      taskPoints: { types, other },
      volume: { enabled: on("volume"), ...volume },
      target: { enabled: on("target"), ...target },
      stars: { enabled: on("stars") },
      timeQuality: { enabled: on("timeQuality"), ...timeQuality },
    },
  };
}

/**
 * The "competition" criterion was removed (user decision 2026-12-27). Alone, it is read as task points without a harder
 * tier or Follow-up points, which score exactly the same; beside task points it counted the same tasks twice, so it is dropped.
 */
function withoutCompetition(source: Record<string, unknown>): Record<string, unknown> {
  if (record(source.comparison).enabled !== true || record(source.volume).enabled === true) return source;
  return { ...source, volume: { enabled: true, hardFrom: DEFAULT_CRITERIA.volume.hardFrom, hardShare: 100 } };
}

/** Criteria without the parts that need Follow-up's review, which Drivers' work does not get. */
function driverCriteria(raw: unknown): Record<string, unknown> {
  const source = record(raw);
  return { ...source, stars: { enabled: false }, volume: { ...record(source.volume), followupPoints: false }, timeQuality: { ...record(source.timeQuality), approvalPoints: 0 } };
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
  // Checked here, not in parseCriteria, so an evaluation stored before the points table existed still loads.
  const { taskPoints, volume } = criteria.value;
  if (volume.enabled && taskPoints.other === 0 && Object.keys(taskPoints.types).length === 0) return { ok: false, error: "invalidTaskPoints" };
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

/** One period an evaluation can be shown for: `key` is "2026-12", "2026-Q4", "2026" or "custom". */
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
  if (evaluation.period === "year") {
    return Array.from({ length: YEAR_CHOICES }, (_, back) => ({ key: String(year - back), start: monthStart(year - back, 1), end: monthStart(year - back + 1, 1) }));
  }
  const quarter = Math.floor((month - 1) / 3);
  return Array.from({ length: QUARTER_CHOICES }, (_, back) => {
    const index = year * 4 + quarter - back;
    const y = Math.floor(index / 4);
    const q = index % 4;
    return { key: `${y}-Q${q + 1}`, start: monthStart(y, q * 3 + 1), end: monthStart(y, q * 3 + 4) };
  });
}

/**
 * The window cut at Riyadh month starts, oldest first. Buckets are per Riyadh day, so reading the parts and
 * joining them gives exactly the buckets of the whole window.
 */
export function monthlyParts(window: Pick<EvaluationWindow, "start" | "end">): Readonly<{ start: number; end: number }>[] {
  const parts: { start: number; end: number }[] = [];
  let start = window.start;
  while (start < window.end) {
    const [year, month] = riyadhDateKey(start).split("-").map(Number);
    const end = Math.min(monthStart(year, month + 1), window.end);
    parts.push({ start, end });
    start = end;
  }
  return parts;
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
  /** Follow-up's 0–10 rating given at approval (a tenth of the evaluation's Follow-up points each). */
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
  /** Average Follow-up rating (0–10) of approved tasks that have one, one decimal; null without any. */
  averageRating: number | null;
  /** Average Follow-up points (1–10, `followup_stars`) of approved tasks that have them, two decimals; null without any. */
  averageStars: number | null;
  /** Approved tasks per worked day (days with reviewed tasks), one decimal; null without such days. */
  dailyAverage: number | null;
  /** Task points criterion (null when off): the period's points (before weight), two decimals; a branch's are its Workers' average. */
  points: number | null;
  /** Daily target (null when off): worked days that reached it, and worked days (per Worker and day). */
  targetDays: number | null;
  workedDays: number;
  /** 0–1; null without timed tasks (or reviewed tasks). */
  onTimeRate: number | null;
  approvalRate: number | null;
}>;

/** One row of a Worker's points history (task points criterion): a day, or a month of an annual evaluation. */
export type DailyPoints = Readonly<{
  /** Asia/Riyadh day, "YYYY-MM-DD" (annual: the month, "YYYY-MM"). */
  day: string;
  approved: number;
  /** Follow-up's points earned that day (null when the rule does not add them). */
  followup: number | null;
  /** Points earned in the row, and the period's total at its end (two decimals). */
  points: number;
  cumulative: number;
}>;

export type Score = Readonly<{
  /** The rating: 0–STAR_SCALE stars (earned ÷ the group's best earned × 10, less any penalty), two decimals. */
  total: number;
  /** Points earned over every criterion (two decimals). */
  earned: number;
  /** Points earned in each criterion; null when disabled. */
  parts: Readonly<Record<ScoredCriterion, number | null>>;
  facts: ScoreFacts;
  /** A single Worker's day-by-day points, oldest first (empty for a branch or when task points are off). */
  days: readonly DailyPoints[];
}>;

/**
 * Two decimals, half up. The digits past the sixth are binary-fraction noise that depends on the order tasks were added up;
 * dropped first, or the same tasks done in another order could round to different points, and so to different ranks.
 */
const round2 = (value: number) => Math.round(Number((value * 100).toFixed(6))) / 100;
const sum = (buckets: readonly TaskBucket[], pick: (bucket: TaskBucket) => number) => buckets.reduce((total, bucket) => total + pick(bucket), 0);

/** Points one approved task of `type` earns by the table (a Driver's trip has no type: `other`). */
export function pointsPerTask(table: TaskPointsTable, type: TaskType | null): number {
  return type === null ? table.other : table.types[type] ?? table.other;
}

/** Table points of the approved tasks among `buckets`. */
export function tablePoints(table: TaskPointsTable, buckets: readonly TaskBucket[]): number {
  return sum(buckets, (bucket) => (bucket.status === "approved" ? bucket.tasks * pointsPerTask(table, bucket.taskType) : 0));
}

/** Follow-up's points on approved tasks: each 0–10 rating earns that tenth of `followupMax`. */
export function followupPointsOf(rule: PointsRule, buckets: readonly TaskBucket[]): number {
  return sum(buckets, (bucket) => (bucket.status === "approved" && bucket.followupRating !== null ? (bucket.followupRating / 10) * rule.followupMax * bucket.tasks : 0));
}

/**
 * Points actually earned from `raw` points: in full up to `hardFrom`, then
 * `hardShare`%. Order-independent, so daily points are differences of
 * running totals.
 */
export function effectivePoints(rule: PointsRule, raw: number): number {
  return raw <= rule.hardFrom ? raw : rule.hardFrom + (raw - rule.hardFrom) * (rule.hardShare / 100);
}

/** Points earned in a period from table points and Follow-up's points (counted only when the rule adds them). */
export function pointsFor(rule: PointsRule, table: number, followup = 0): number {
  return effectivePoints(rule, table + (rule.followupPoints ? followup : 0));
}

/** A points history has a row per day; an annual one a row per month (365 rows per Worker would be unreadable and slow to send). */
export type HistoryUnit = "day" | "month";
export const historyUnitOf = (period: EvaluationPeriod): HistoryUnit => (period === "year" ? "month" : "day");

/** One Worker's points history: every day (or month) with finished tasks, oldest first. */
export function dailyPoints(criteria: Pick<EvaluationCriteria, "taskPoints" | "volume">, buckets: readonly TaskBucket[], unit: HistoryUnit = "day"): DailyPoints[] {
  const rule = criteria.volume;
  const days = new Map<string, TaskBucket[]>();
  for (const bucket of buckets) {
    const key = unit === "month" ? bucket.day.slice(0, 7) : bucket.day;
    const own = days.get(key);
    if (own) own.push(bucket);
    else days.set(key, [bucket]);
  }
  let table = 0;
  let followup = 0;
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([day, own]) => {
    const before = pointsFor(rule, table, followup);
    const dayFollowup = followupPointsOf(rule, own);
    table += tablePoints(criteria.taskPoints, own);
    followup += dayFollowup;
    const after = pointsFor(rule, table, followup);
    return { day, approved: sum(own, (bucket) => (bucket.status === "approved" ? bucket.tasks : 0)), followup: rule.followupPoints ? round2(dayFollowup) : null, points: round2(after - before), cumulative: round2(after) };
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

/**
 * Scores one set of finished tasks (one Worker, or a whole branch's pooled
 * facts): the points of every criterion, without limit. The rating here is
 * as if these tasks were the best of their group; `rateGroup` sets it.
 */
export function scoreBuckets(buckets: readonly TaskBucket[], criteria: EvaluationCriteria, history: HistoryUnit = "day"): Score {
  const approved = buckets.filter((bucket) => bucket.status === "approved");
  const done = buckets.filter((bucket) => bucket.status !== "rejected");
  const approvedCount = sum(approved, (bucket) => bucket.tasks);
  const rejectedCount = sum(buckets, (bucket) => (bucket.status === "rejected" ? bucket.tasks : 0));
  const rated = approved.filter((bucket) => bucket.followupRating !== null);
  const ratedCount = sum(rated, (bucket) => bucket.tasks);
  const averageRating = ratedCount > 0 ? Math.round((sum(rated, (bucket) => bucket.followupRating! * bucket.tasks) / ratedCount) * 10) / 10 : null;
  const starred = approved.filter((bucket) => bucket.followupStars !== null);
  const starredCount = sum(starred, (bucket) => bucket.tasks);
  const starsGiven = sum(starred, (bucket) => bucket.followupStars! * bucket.tasks);
  const averageStars = starredCount > 0 ? round2(starsGiven / starredCount) : null;
  const days = workedDays(buckets);
  const dailyAverage = days.length > 0 ? Math.round((days.reduce((total, count) => total + count, 0) / days.length) * 10) / 10 : null;
  const targetDays = days.filter((count) => count >= criteria.target.tasks).length;
  // Task points per Worker (a branch's are its Workers' average, over Workers with reviewed tasks).
  const byWorker = bucketsByWorker(buckets);
  const workerPoints = [...byWorker.values()]
    .filter((own) => own.some((bucket) => bucket.status !== "pending"))
    .map((own) => pointsFor(criteria.volume, tablePoints(criteria.taskPoints, own), followupPointsOf(criteria.volume, own)));
  const points = workerPoints.length > 0 ? workerPoints.reduce((total, value) => total + value, 0) / workerPoints.length : 0;
  const timedCount = sum(done, (bucket) => (bucket.onTime === null ? 0 : bucket.tasks));
  const onTimeRate = timedCount > 0 ? sum(done, (bucket) => (bucket.onTime === true ? bucket.tasks : 0)) / timedCount : null;
  const approvedOnTime = sum(approved, (bucket) => (bucket.onTime === true ? bucket.tasks : 0));
  const reviewed = approvedCount + rejectedCount;
  const approvalRate = reviewed > 0 ? approvedCount / reviewed : null;
  const { onTimePoints, approvalPoints } = criteria.timeQuality;

  const raw: Record<ScoredCriterion, number> = {
    volume: points,
    target: targetDays * criteria.target.points,
    stars: starsGiven,
    timeQuality: approvedOnTime * onTimePoints + approvedCount * approvalPoints,
  };
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? round2(raw[key]) : null])) as Record<ScoredCriterion, number | null>;
  const earned = round2(SCORED_CRITERIA.reduce((total, key) => total + (parts[key] ?? 0), 0));
  return {
    total: earned > 0 ? STAR_SCALE : 0,
    earned, parts,
    facts: {
      finished: sum(buckets, (bucket) => bucket.tasks), approved: approvedCount, rejected: rejectedCount, averageRating, averageStars, dailyAverage, onTimeRate, approvalRate,
      points: criteria.volume.enabled ? round2(points) : null,
      targetDays: criteria.target.enabled ? targetDays : null,
      workedDays: days.length,
    },
    days: criteria.volume.enabled && byWorker.size === 1 ? dailyPoints(criteria, buckets, history) : [],
  };
}

/** Average of several Workers' scores (branch "per_worker"); facts are the branch's pooled facts. */
function averageScores(scores: readonly Score[], facts: ScoreFacts, criteria: EvaluationCriteria): Score {
  const mean = (pick: (score: Score) => number) => (scores.length === 0 ? 0 : round2(scores.reduce((total, score) => total + pick(score), 0) / scores.length));
  const parts = Object.fromEntries(SCORED_CRITERIA.map((key) => [key, criteria[key].enabled ? mean((score) => score.parts[key] ?? 0) : null])) as Record<ScoredCriterion, number | null>;
  return { total: mean((score) => score.total), earned: mean((score) => score.earned), parts, facts, days: [] };
}

export type EvaluatedWorker = Readonly<{ id: string; name: string; branchId: string | null }>;
/** `penalty`: stars taken off the Worker's rating (already out of `score.total`) for tasks not accepted in time. */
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
  /** Every Worker of the branch, best first. */
  workers: WorkerResult[];
}>;

/** Ratings of a group: the most points earned = STAR_SCALE stars, the others their share of it (before penalties). */
function rateGroup<T extends { score: Score }>(rows: readonly T[]): T[] {
  const best = rows.reduce((top, row) => Math.max(top, row.score.earned), 0);
  return rows.map((row) => ({ ...row, score: { ...row.score, total: best > 0 ? round2((row.score.earned / best) * STAR_SCALE) : 0 } }));
}

/** Highest rating first, then most points earned. */
function compareScores(a: Score, b: Score): number {
  return b.total - a.total || b.earned - a.earned;
}

function rankRows<T extends { score: Score; active: boolean }>(rows: readonly T[], tieBreak: (a: T, b: T) => number): (T & { rank: number | null })[] {
  const sorted = [...rows].sort((a, b) => Number(b.active) - Number(a.active) || compareScores(a.score, b.score) || tieBreak(a, b));
  let rank = 0;
  return sorted.map((row, index) => {
    if (!row.active) return { ...row, rank: null };
    const previous = sorted[index - 1];
    if (!previous || !previous.active || compareScores(previous.score, row.score) !== 0) rank = index + 1;
    return { ...row, rank };
  });
}

/** Stars to take off each Worker's rating in the period (user request 2026-12-20: one per task they were free for but did not accept in time). */
export type StarPenalties = ReadonlyMap<string, number>;

/** A Worker's score without the penalty's stars, never below zero; the criteria and facts stay as earned. */
export function withPenalty(score: Score, penalty: number): Score {
  return penalty > 0 ? { ...score, total: Math.max(0, round2(score.total - penalty)) } : score;
}

/**
 * Scores every branch the evaluation covers (the chosen ones, or all) from the
 * period's task buckets. Tasks of Workers outside those branches are ignored.
 * A Worker is rated against the best Worker of their branch; a branch's
 * points are its active Workers' average, rated against the best branch.
 * Penalties lower the Workers' own ratings and ranks, never their branch's.
 */
export function buildEvaluationResults(input: Readonly<{
  evaluation: Pick<EvaluationConfig, "branchIds" | "aggregate" | "criteria"> & Partial<Pick<EvaluationConfig, "period">>;
  branches: readonly Readonly<{ id: string; name: string }>[];
  workers: readonly EvaluatedWorker[];
  buckets: readonly TaskBucket[];
  penalties?: StarPenalties;
  locale: string;
}>): BranchResult[] {
  const { criteria } = input.evaluation;
  const history = historyUnitOf(input.evaluation.period ?? "month");
  const chosen = new Set(input.evaluation.branchIds);
  const branches = chosen.size === 0 ? input.branches : input.branches.filter((branch) => chosen.has(branch.id));
  const byWorker = bucketsByWorker(input.buckets);

  const rows = branches.map((branch) => {
    const members = input.workers.filter((worker) => worker.branchId === branch.id);
    const workers = rankRows(
      rateGroup(members.map((worker) => {
        const own = byWorker.get(worker.id) ?? [];
        return { id: worker.id, name: worker.name, active: own.length > 0, score: scoreBuckets(own, criteria, history), penalty: input.penalties?.get(worker.id) ?? 0 };
      })).map((worker) => ({ ...worker, score: withPenalty(worker.score, worker.penalty) })),
      (a, b) => a.name.localeCompare(b.name, input.locale) || a.id.localeCompare(b.id),
    ).map((worker): WorkerResult => ({ id: worker.id, name: worker.name, rank: worker.rank, score: worker.score, penalty: worker.penalty }));
    const pooled = members.flatMap((worker) => byWorker.get(worker.id) ?? []);
    const active = workers.filter((worker) => worker.rank !== null);
    const score = averageScores(active.map((worker) => scoreBuckets(byWorker.get(worker.id) ?? [], criteria)), scoreBuckets(pooled, criteria).facts, criteria);
    return { branchId: branch.id, branchName: branch.name, score, activeWorkers: active.length, workers, active: pooled.length > 0 };
  });
  return rankRows(rateGroup(rows), (a, b) => a.branchName.localeCompare(b.branchName, input.locale) || a.branchId.localeCompare(b.branchId))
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
 * Scores the chosen Workers of a "workers" (or "drivers") evaluation, each on
 * their own tasks, ranked together (branch shown for reference); competition
 * is against the best of the group. Chosen ids that are no longer accounts of
 * that role are left out.
 */
export function buildWorkerGroupResults(input: Readonly<{
  evaluation: Pick<EvaluationConfig, "workerIds" | "criteria"> & Partial<Pick<EvaluationConfig, "period">>;
  branches: readonly Readonly<{ id: string; name: string }>[];
  workers: readonly EvaluatedWorker[];
  buckets: readonly TaskBucket[];
  penalties?: StarPenalties;
  locale: string;
}>): GroupWorkerResult[] {
  const { criteria } = input.evaluation;
  const history = historyUnitOf(input.evaluation.period ?? "month");
  const chosen = new Set(input.evaluation.workerIds);
  const branchNames = new Map(input.branches.map((branch) => [branch.id, branch.name]));
  const byWorker = bucketsByWorker(input.buckets);
  const group = input.workers.filter((worker) => chosen.has(worker.id));
  return rankRows(
    rateGroup(group.map((worker) => {
      const own = byWorker.get(worker.id) ?? [];
      return { ...worker, active: own.length > 0, score: scoreBuckets(own, criteria, history), penalty: input.penalties?.get(worker.id) ?? 0 };
    })).map((worker) => ({ ...worker, score: withPenalty(worker.score, worker.penalty) })),
    (a, b) => a.name.localeCompare(b.name, input.locale) || a.id.localeCompare(b.id),
  ).map((worker): GroupWorkerResult => ({
    id: worker.id, name: worker.name, rank: worker.rank, score: worker.score, penalty: worker.penalty,
    branchName: worker.branchId === null ? null : branchNames.get(worker.branchId) ?? null,
  }));
}

/** A new evaluation's starting values: monthly, every branch, no criterion chosen yet (the Admin picks at least one). */
export const DEFAULT_CRITERIA: EvaluationCriteria = {
  taskPoints: { types: {}, other: 0 },
  // The user's example (2026-12-19): harder from 7 stars of 10 points = 70 points, at about half (7 of 15 tasks).
  volume: { enabled: false, hardFrom: 70, hardShare: 50, followupPoints: false, followupMax: 5 },
  target: { enabled: false, tasks: 7, points: 10 },
  timeQuality: { enabled: false, onTimePoints: 0, approvalPoints: 0 },
  stars: { enabled: false },
};

/** What Follow-up must give a task: a 0–10 rating (`points`: task points with Follow-up points), 1–10 points (`stars`: the Follow-up points criterion), both or neither. */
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
