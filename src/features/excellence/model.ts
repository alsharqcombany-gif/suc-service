import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { locales, type Locale } from "../../i18n/config";
import { isTaskTypeKey, MAX_PHOTOS, TASK_TYPE_NAME_MAX, TASK_TYPE_NAME_MIN, TASK_TYPES, CUSTOM_READING_ID, CUSTOM_READING_KINDS, CUSTOM_READINGS_MAX, READING_NAME_MAX, READING_TIMINGS, READINGS, type CustomReading, type Reading, type ReadingRule, type ReadingTiming, type TaskType, type PhotoMinimums, type TaskTypeNames, type WorkStatus } from "../work/model";
import { DEFAULT_FAULT_ACTION, isFaultAction, type FaultAction } from "../faults/model";
import { fillNames } from "../translation/model";

/**
 * Excellence & evaluation dashboard (لوحة التميز والتقييم) and the task-type
 * ratings behind it. User decisions 2026-12-09:
 *
 * - The Admin sets one rating from 1 to 10 per task type (1 to 5 until 2026-12-22; migration 20261222220000 doubled stored ratings) (Admin Settings →
 *   "Tasks and Evaluations", which also adds and hides task types). When Follow-up approves a task,
 *   the Worker receives that type's rating; the database copies it onto the
 *   task at approval (migration 20261209120000), so it never changes later.
 * - Daily ranking: who did the most work today in the branch.
 * - Monthly top 3: who did the most work approved by Follow-up this month.
 * - Days and months are Asia/Riyadh. Tasks belong to the day/month they were
 *   finished. A Worker without rated tasks has no rating (never zero).
 * - Workers see only the Workers of their own branch (server-held branch).
 */

export const RATING_MIN = 1;
export const RATING_MAX = 10;

/**
 * A task type in "Tasks and Evaluations" (Admin Settings): built-in or added
 * by the Admin, its rating (built-in types may have none), and whether
 * Workers can choose it. Added types carry their four names.
 */
export type TaskTypeCard = Readonly<{
  key: TaskType;
  builtin: boolean;
  names: TaskTypeNames | null;
  rating: number | null;
  /** «بتقييم» (true): its tasks count in the Admin's evaluations; «بدون تقييم» (false): left out (2026-12-19). */
  evaluated: boolean;
  hidden: boolean;
  minPhotos: PhotoMinimums;
  /** Target time in minutes (null = none); copied onto tasks at start (migration 20261212090000). */
  allottedMinutes: number | null;
  /** Vehicle readings its Workers give, and when (2026-12-27); a reading left out is not asked. */
  readings: ReadingRule;
  /** The only branch whose Workers see the type; null = every branch. */
  branchId: string | null;
  /** Signed URL of the image the Admin uploaded; null = the built-in icon. */
  imageUrl: string | null;
  /** What a fault report does to the task (2026-12-22): end it as transferred to maintenance, or let it continue. */
  faultAction: FaultAction;
  updatedAt: string;
}>;

export type RatingError = "invalidTaskType" | "invalidRating" | "invalidFaultAction" | "invalidNames" | "invalidPhotos" | "invalidReadings" | "invalidTime" | "invalidBranch" | "inUse" | "builtin" | "notFound" | "forbidden" | "failed";

/** Image of a task type (user request 2026-12-21): longest side sent by the device, and largest file accepted (mirror of the bucket's limit). */
export const TASK_TYPE_IMAGE_EDGE = 256;
export const TASK_TYPE_IMAGE_MAX_BYTES = 512 * 1024;
export type TaskTypeImageError = "invalidImage" | "imageTooLarge" | "notFound" | "forbidden" | "failed";

/** Largest allotted time: one day (mirror of SQL `worker_task_types_allotted_minutes`). */
export const ALLOTTED_MINUTES_MAX = 1440;

/** Allotted time and branch of any type (user decision 2026-12-12). */
export type TaskTypeSettings = Readonly<{ allottedMinutes: number | null; branchId: string | null; /** 2026-12-22; absent = "continue". */ faultAction: FaultAction; /** 2026-12-27; absent = none. */ readings: ReadingRule }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isTiming = (value: unknown): value is ReadingTiming => (READING_TIMINGS as readonly unknown[]).includes(value);

/** The readings the Admin added: each with its own id, a name, a kind and a timing; no name twice. */
function parseCustomReadings(raw: unknown): CustomReading[] | null {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > CUSTOM_READINGS_MAX) return null;
  const custom: CustomReading[] = [];
  for (const item of raw as unknown[]) {
    const { id, name: typed, kind, timing } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const name = normalizeTaskTypeName(typed);
    if (typeof id !== "string" || !CUSTOM_READING_ID.test(id) || !isTiming(timing) || !(CUSTOM_READING_KINDS as readonly unknown[]).includes(kind)) return null;
    if (name.length < 2 || name.length > READING_NAME_MAX || custom.some((other) => other.id === id || other.name === name)) return null;
    custom.push({ id, name, kind: kind as CustomReading["kind"], timing });
  }
  return custom;
}

/** The readings a type asks for: each "before", "after", "both", or empty / "none" = not asked; and the added ones. */
function parseReadingRule(raw: unknown): ReadingRule | null {
  if (raw == null) return {};
  if (typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const rule: Partial<Record<Reading, ReadingTiming>> = {};
  for (const reading of READINGS) {
    const timing = source[reading];
    if (timing == null || timing === "" || timing === "none") continue;
    if (!isTiming(timing)) return null;
    rule[reading] = timing;
  }
  const custom = parseCustomReadings(source.custom);
  return custom && (custom.length > 0 ? { ...rule, custom } : rule);
}

/**
 * Validates the allotted time (empty = no target, else whole minutes from 1 to
 * ALLOTTED_MINUTES_MAX) and the branch (empty = all branches, else a branch
 * id; whether it exists is checked by the database).
 */
export function parseTaskTypeSettings(raw: unknown): { ok: true; value: TaskTypeSettings } | { ok: false; error: RatingError } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const time = typeof source.allottedMinutes === "string" ? source.allottedMinutes.trim() : typeof source.allottedMinutes === "number" ? String(source.allottedMinutes) : source.allottedMinutes == null ? "" : null;
  if (time === null) return { ok: false, error: "invalidTime" };
  let allottedMinutes: number | null = null;
  if (time !== "") {
    if (!/^\d{1,4}$/.test(time)) return { ok: false, error: "invalidTime" };
    allottedMinutes = Number(time);
    if (allottedMinutes < 1 || allottedMinutes > ALLOTTED_MINUTES_MAX) return { ok: false, error: "invalidTime" };
  }
  const branch = typeof source.branchId === "string" ? source.branchId.trim() : source.branchId == null ? "" : null;
  if (branch === null || (branch !== "" && !UUID.test(branch))) return { ok: false, error: "invalidBranch" };
  // What a fault report does to the task (2026-12-22): missing (an older form) = continue.
  const faultAction = source.faultAction == null || source.faultAction === "" ? DEFAULT_FAULT_ACTION : source.faultAction;
  if (!isFaultAction(faultAction)) return { ok: false, error: "invalidFaultAction" };
  const readings = parseReadingRule(source.readings);
  if (!readings) return { ok: false, error: "invalidReadings" };
  return { ok: true, value: { allottedMinutes, branchId: branch === "" ? null : branch.toLowerCase(), faultAction, readings } };
}

/** Whether a Worker of `branchId` may use a type limited to `typeBranchId` (null = all branches). */
export function typeAvailableInBranch(typeBranchId: string | null, branchId: string | null): boolean {
  return typeBranchId === null || typeBranchId === branchId;
}

/**
 * The task-type dialog's «التقييم» choice (user request 2026-12-19, replacing
 * the 1–5 rating there): "rated" = «بتقييم», counted in evaluations;
 * "unrated" = «بدون تقييم», left out.
 */
export const TASK_EVALUATION_CHOICES = ["rated", "unrated"] as const;
export type TaskEvaluationChoice = (typeof TASK_EVALUATION_CHOICES)[number];

function parseEvaluated(value: unknown): boolean | null {
  if (value === "rated" || value === true) return true;
  if (value === "unrated" || value === false) return false;
  return null;
}

/** Validates a type's «بتقييم» / «بدون تقييم» choice (any type). */
export function parseTaskEvaluation(raw: Readonly<{ taskType: unknown; evaluated: unknown }>): { ok: true; value: { taskType: TaskType; evaluated: boolean } } | { ok: false; error: RatingError } {
  const taskType = parseTaskType(raw.taskType);
  if (!taskType) return { ok: false, error: "invalidTaskType" };
  const evaluated = parseEvaluated(raw.evaluated);
  if (evaluated === null) return { ok: false, error: "invalidRating" };
  return { ok: true, value: { taskType, evaluated } };
}

export function parseTaskType(value: unknown): TaskType | null {
  return isTaskTypeKey(value) ? value : null;
}

/** A name as stored: trimmed and single-spaced (mirror of SQL `worker_task_type_names_valid`). */
export function normalizeTaskTypeName(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

/** Validates the four names of an added type. */
export function parseTaskTypeNames(raw: Readonly<Record<string, unknown>>): { ok: true; value: TaskTypeNames } | { ok: false; error: RatingError } {
  const names = {} as Record<Locale, string>;
  // Typed in one language at least; the rest take it and are translated automatically.
  const filled = fillNames(raw);
  for (const locale of locales) {
    const name = normalizeTaskTypeName(filled[locale]);
    if (name.length < TASK_TYPE_NAME_MIN || name.length > TASK_TYPE_NAME_MAX) return { ok: false, error: "invalidNames" };
    names[locale] = name;
  }
  return { ok: true, value: names };
}

/** Photo minimums of an added type: whole numbers from 0 (optional) to MAX_PHOTOS on each side. */
export function parsePhotoMinimums(raw: unknown): { ok: true; value: PhotoMinimums } | { ok: false; error: RatingError } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const side = (value: unknown): number | null => {
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (!/^\d{1,2}$/.test(text)) return null;
    const count = Number(text);
    return count <= MAX_PHOTOS ? count : null;
  };
  const before = side(source.before);
  const after = side(source.after);
  if (before === null || after === null) return { ok: false, error: "invalidPhotos" };
  return { ok: true, value: { before, after } };
}

export function parseNewTaskType(raw: Readonly<{ names: Readonly<Record<string, unknown>>; evaluated: unknown; photos: unknown; settings: unknown }>): { ok: true; value: { names: TaskTypeNames; evaluated: boolean; photos: PhotoMinimums; settings: TaskTypeSettings } } | { ok: false; error: RatingError } {
  const names = parseTaskTypeNames(raw.names);
  if (!names.ok) return names;
  const evaluated = parseEvaluated(raw.evaluated);
  if (evaluated === null) return { ok: false, error: "invalidRating" };
  const photos = parsePhotoMinimums(raw.photos);
  if (!photos.ok) return photos;
  const settings = parseTaskTypeSettings(raw.settings);
  if (!settings.ok) return settings;
  return { ok: true, value: { names: names.value, evaluated, photos: photos.value, settings: settings.value } };
}

/** Built-in types first in their usual order, then added types oldest first. */
export function sortTaskTypeCards<T extends Pick<TaskTypeCard, "key" | "builtin">>(cards: readonly T[], created: (card: T) => string): T[] {
  const order = (key: string) => (TASK_TYPES as readonly string[]).indexOf(key);
  return [...cards].sort((a, b) => Number(b.builtin) - Number(a.builtin) || (a.builtin ? order(a.key) - order(b.key) : created(a).localeCompare(created(b))));
}

// ── Time windows (Asia/Riyadh) ──────────────────────────────────────────────

export type Window = Readonly<{ start: number; end: number }>;

export function riyadhDayWindow(now: number): Window {
  const start = riyadhDayStart(riyadhDateKey(now))!;
  return { start, end: start + 24 * 60 * 60_000 };
}

export function riyadhMonthWindow(now: number): Window {
  const [year, month] = riyadhDateKey(now).split("-").map(Number);
  const start = riyadhDayStart(`${year}-${String(month).padStart(2, "0")}-01`)!;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return { start, end: riyadhDayStart(`${nextYear}-${String(nextMonth).padStart(2, "0")}-01`)! };
}

// ── Rankings ────────────────────────────────────────────────────────────────

export type BranchWorker = Readonly<{ id: string; name: string; /** Address of the profile picture; none when absent. */ avatarUrl?: string | null; /** Named only on the board of every branch. */ branchName?: string }>;

/** A finished or active task, as the ranking needs it. */
export type RankingTask = Readonly<{ workerId: string; status: WorkStatus; completedAt: string | null; rating: number | null }>;

/** Daily level from today's average rating; no rating yet or no work are levels of their own. */
export type DailyLevel = "excellent" | "veryGood" | "good" | "needsImprovement" | "awaitingRating" | "unrated" | "noActivity";
/** Where the Worker's work stands today. */
export type CompletionState = "inProgress" | "awaitingReview" | "reviewed" | "completed" | "rejected" | "notStarted";

export type DailyRow = Readonly<{
  worker: BranchWorker;
  /** Competition rank (1, 2, 2, 4); null without work today. */
  rank: number | null;
  /** Tasks finished today, excluding rejected ones. */
  completed: number;
  /** Average rating of today's approved, rated tasks (one decimal); null when none. */
  rating: number | null;
  level: DailyLevel;
  state: CompletionState;
}>;

export type MonthlyLeader = Readonly<{
  worker: BranchWorker;
  rank: number;
  /** Tasks finished this month and approved by Follow-up (the ranking measure). */
  approved: number;
  /** Tasks finished this month, excluding rejected ones. */
  completed: number;
  /** Average rating of this month's approved, rated tasks (one decimal); null when none. */
  rating: number | null;
}>;

export type ExcellenceBoard = Readonly<{ daily: DailyRow[]; topMonthly: MonthlyLeader[] }>;

/** Rejected work does not count as done; recorded unevaluated tasks count without a rating. */
function countsAsDone(status: WorkStatus): boolean {
  return status === "pending" || status === "approved" || status === "recorded";
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

/** `awaiting`: some of the work can still get a rating (false: only tasks of types without evaluation). */
export function dailyLevel(completed: number, rating: number | null, awaiting = true): DailyLevel {
  if (completed === 0 && rating === null) return "noActivity";
  if (rating === null) return awaiting ? "awaitingRating" : "unrated";
  // Out of 10 (user decision 2026-12-22): the former 4.5 / 3.5 / 2.5 out of 5, doubled.
  if (rating >= 9) return "excellent";
  if (rating >= 7) return "veryGood";
  if (rating >= 5) return "good";
  return "needsImprovement";
}

/** Higher measure first, then higher rating (no rating last), then name; equal measure and rating share a rank. */
function rankBy<T extends { worker: BranchWorker; rating: number | null }>(rows: T[], measure: (row: T) => number, locale: string): (T & { rank: number })[] {
  const sorted = [...rows].sort((a, b) =>
    measure(b) - measure(a)
    || (b.rating ?? -1) - (a.rating ?? -1)
    || a.worker.name.localeCompare(b.worker.name, locale)
    || a.worker.id.localeCompare(b.worker.id));
  let rank = 0;
  return sorted.map((row, index) => {
    const previous = sorted[index - 1];
    if (!previous || measure(previous) !== measure(row) || previous.rating !== row.rating) rank = index + 1;
    return { ...row, rank };
  });
}

/**
 * The branch board from the branch's Workers and their tasks finished this
 * month (plus their tasks in progress). Tasks of other workers are ignored.
 */
export function buildExcellenceBoard(input: Readonly<{ workers: readonly BranchWorker[]; tasks: readonly RankingTask[]; now: number; locale: string }>): ExcellenceBoard {
  const day = riyadhDayWindow(input.now);
  const month = riyadhMonthWindow(input.now);
  const ids = new Set(input.workers.map((worker) => worker.id));
  const within = (task: RankingTask, window: Window) => {
    if (!task.completedAt) return false;
    const at = Date.parse(task.completedAt);
    return at >= window.start && at < window.end;
  };
  const byWorker = new Map<string, RankingTask[]>();
  for (const task of input.tasks) {
    if (!ids.has(task.workerId)) continue;
    byWorker.set(task.workerId, [...(byWorker.get(task.workerId) ?? []), task]);
  }

  const dailyRows = input.workers.map((worker) => {
    const tasks = byWorker.get(worker.id) ?? [];
    const today = tasks.filter((task) => within(task, day));
    const done = today.filter((task) => countsAsDone(task.status));
    const rating = average(today.filter((task) => task.status === "approved" && task.rating !== null).map((task) => task.rating!));
    const state: CompletionState = tasks.some((task) => task.status === "in_progress") ? "inProgress"
      : today.some((task) => task.status === "pending") ? "awaitingReview"
      : today.some((task) => task.status === "approved") ? "reviewed"
      // Only tasks of types without evaluation: done, with nothing to review (it said "not started", QA 2026-12-24).
      : done.length > 0 ? "completed"
      // Everything finished today was rejected: none of it counts, but the Worker did work (it said "reviewed", 2026-12-31).
      : today.some((task) => task.status === "rejected") ? "rejected"
      : "notStarted";
    return { worker, completed: done.length, rating, level: dailyLevel(done.length, rating, done.some((task) => task.status !== "recorded")), state };
  });
  const active = rankBy(dailyRows.filter((row) => row.completed > 0), (row) => row.completed, input.locale);
  const idle = dailyRows.filter((row) => row.completed === 0)
    .sort((a, b) => a.worker.name.localeCompare(b.worker.name, input.locale) || a.worker.id.localeCompare(b.worker.id))
    .map((row) => ({ ...row, rank: null }));

  const monthlyRows = input.workers.map((worker) => {
    const tasks = (byWorker.get(worker.id) ?? []).filter((task) => within(task, month));
    const approved = tasks.filter((task) => task.status === "approved");
    return {
      worker,
      approved: approved.length,
      completed: tasks.filter((task) => countsAsDone(task.status)).length,
      rating: average(approved.filter((task) => task.rating !== null).map((task) => task.rating!)),
    };
  });
  const topMonthly = rankBy(monthlyRows.filter((row) => row.approved > 0), (row) => row.approved, input.locale).slice(0, 3);

  return { daily: [...active, ...idle], topMonthly };
}

/** Private Realtime topic that signals a change in a branch's rankings (no data in the message). */
export function excellenceTopic(branchId: string): string {
  return `excellence:${branchId}`;
}
export const EXCELLENCE_EVENT = "changed";
