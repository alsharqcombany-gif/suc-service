import type { TaskType, TaskTypeNames } from "@/features/work/model";

/**
 * Appeals against a poor evaluation (user decisions 2026-12-22, M3; migration 20261223110000).
 *
 * A Worker credited with a task may appeal Follow-up's decision on it when it was rejected, or approved
 * with points or stars below the Admin's thresholds; within 7 days of the decision; one appeal a week
 * per Worker (Sunday–Saturday, Riyadh), withdrawn and refused ones included; one open appeal per task.
 * The Admin keeps the evaluation, modifies it, or reopens the task for Follow-up to review again; the
 * decision applies to every credited Worker and the whole history is kept.
 *
 * The database decides (`appeal_refusal`, `appeal_submit`, `appeal_decide`); `appealRefusal` below
 * mirrors it only to show or hide the button.
 */

export const APPEAL_STATUSES = ["open", "withdrawn", "kept", "modified", "reopened"] as const;
export type AppealStatus = (typeof APPEAL_STATUSES)[number];

export const APPEAL_ACTIONS = ["keep", "modify", "reopen"] as const;
export type AppealAction = (typeof APPEAL_ACTIONS)[number];

/** Why a Worker may not appeal a task now; "ok" when they may. Same codes as `appeal_refusal`. */
export const APPEAL_REFUSALS = ["ok", "role", "notFound", "notEvaluated", "notPoor", "expired", "alreadyAppealed", "weekly"] as const;
export type AppealRefusal = (typeof APPEAL_REFUSALS)[number];

export type AppealError = Exclude<AppealRefusal, "ok"> | "reason" | "invalid" | "notOpen" | "changed" | "forbidden" | "failed";
const APPEAL_ERRORS: ReadonlySet<string> = new Set<AppealError>(["role", "notFound", "notEvaluated", "notPoor", "expired", "alreadyAppealed", "weekly", "reason", "invalid", "notOpen", "changed", "forbidden", "failed"]);

export const APPEAL_REASON_MIN = 10;
export const APPEAL_REASON_MAX = 1000;
export const APPEAL_NOTE_MIN = 2;
export const APPEAL_NOTE_MAX = 1000;
export const APPEAL_DAYS = 7;
const DAY_MS = 86_400_000;
/** Riyadh is UTC+3 all year. */
const RIYADH_OFFSET_MS = 3 * 3_600_000;

/** The Admin's thresholds (null: not used), as the Worker is told them. */
export type AppealRules = Readonly<{ pointsBelow: number | null; starsBelow: number | null; days: number }>;
export const NO_APPEAL_RULES: AppealRules = { pointsBelow: null, starsBelow: null, days: APPEAL_DAYS };

/** One appeal, as a credited Worker sees it. */
export type ReportAppeal = Readonly<{
  id: string;
  reportId: string;
  /** Who appealed (one of the credited Workers). */
  workerId: string;
  status: AppealStatus;
  reason: string;
  /** Sunday (Riyadh) of its week, YYYY-MM-DD. */
  weekStart: string;
  /** When the decision appealed against was made: one appeal per decision. */
  appealedReviewedAt: string;
  decisionNote: string | null;
  decidedAt: string | null;
  rereviewedAt: string | null;
  createdAt: string;
}>;

/** A Worker's appeals (theirs and those on tasks they are credited with) and the rules. */
export type WorkerAppeals = Readonly<{ rules: AppealRules; appeals: readonly ReportAppeal[] }>;

/** An open appeal, for the Admin to decide. */
export type OpenAppeal = Readonly<{
  id: string;
  reportId: string;
  worker: string;
  branch: string | null;
  /** Every credited Worker, by name (the decision applies to all). */
  credited: string[];
  reason: string;
  createdAt: string;
  appealedStatus: "approved" | "rejected";
  appealedPoints: number | null;
  appealedStars: number | null;
  appealedReviewedAt: string;
  reviewedBy: string | null;
  reviewNote: string | null;
  taskTitle: string | null;
  taskType: TaskType | null;
  taskTypeNames: TaskTypeNames | null;
  vehicle: string | null;
  completedAt: string | null;
}>;

export function isAppealStatus(value: unknown): value is AppealStatus {
  return typeof value === "string" && (APPEAL_STATUSES as readonly string[]).includes(value);
}

export function isAppealAction(value: unknown): value is AppealAction {
  return typeof value === "string" && (APPEAL_ACTIONS as readonly string[]).includes(value);
}

export function isAppealRefusal(value: unknown): value is AppealRefusal {
  return typeof value === "string" && (APPEAL_REFUSALS as readonly string[]).includes(value);
}

/** The known error behind a database message (`suc:appeal_<code>`), or null. */
export function appealErrorOf(message: string | undefined): AppealError | null {
  const match = /suc:appeal_([a-zA-Z]+)/.exec(message ?? "");
  return match && APPEAL_ERRORS.has(match[1]) ? (match[1] as AppealError) : null;
}

/** Trimmed text of `min`–`max` characters, or null. */
function parseText(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length >= min && text.length <= max ? text : null;
}

export function parseAppealReason(value: unknown): string | null {
  return parseText(value, APPEAL_REASON_MIN, APPEAL_REASON_MAX);
}

export function parseAppealNote(value: unknown): string | null {
  return parseText(value, APPEAL_NOTE_MIN, APPEAL_NOTE_MAX);
}

/** An optional whole number in [min, max]: null when empty, undefined when invalid. */
export function parseOptionalScore(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(number) && number >= min && number <= max ? number : undefined;
}

export type AppealDecision =
  | Readonly<{ action: "keep" | "reopen"; note: string }>
  | Readonly<{ action: "modify"; note: string; status: "rejected" }>
  | Readonly<{ action: "modify"; note: string; status: "approved"; points: number | null; stars: number | null }>;

/** The Admin's decision, checked as `appeal_decide` checks it; null when invalid. */
export function parseAppealDecision(input: Readonly<{ action: unknown; note: unknown; status?: unknown; points?: unknown; stars?: unknown }>): AppealDecision | null {
  const note = parseAppealNote(input.note);
  if (!note || !isAppealAction(input.action)) return null;
  if (input.action !== "modify") return { action: input.action, note };
  if (input.status === "rejected") {
    const empty = (value: unknown) => value === null || value === undefined || value === "";
    return empty(input.points) && empty(input.stars) ? { action: "modify", note, status: "rejected" } : null;
  }
  if (input.status !== "approved") return null;
  const points = parseOptionalScore(input.points, 0, 10);
  const stars = parseOptionalScore(input.stars, 1, 10);
  return points === undefined || stars === undefined ? null : { action: "modify", note, status: "approved", points, stars };
}

/** The thresholds the Admin sets: points 1–10 and stars 2–10, each optional; undefined when invalid. */
export function parseAppealThresholds(points: unknown, stars: unknown): { pointsBelow: number | null; starsBelow: number | null } | undefined {
  const pointsBelow = parseOptionalScore(points, 1, 10);
  const starsBelow = parseOptionalScore(stars, 2, 10);
  return pointsBelow === undefined || starsBelow === undefined ? undefined : { pointsBelow, starsBelow };
}

/** Sunday (Riyadh) of the week of `at`, YYYY-MM-DD (as `appeal_week_start`). */
export function appealWeekStart(at: number): string {
  const riyadh = new Date(at + RIYADH_OFFSET_MS);
  const sunday = new Date(Date.UTC(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate() - riyadh.getUTCDay()));
  return sunday.toISOString().slice(0, 10);
}

/** Whether an approved evaluation is below a threshold. */
export function isPoorRating(rules: AppealRules, points: number | null, stars: number | null): boolean {
  return (rules.pointsBelow !== null && points !== null && points < rules.pointsBelow)
    || (rules.starsBelow !== null && stars !== null && stars < rules.starsBelow);
}

type AppealableReport = Readonly<{ id: string; status: string; reviewedAt: string | null; followupRating: number | null; followupStars: number | null }>;

const sameTime = (a: string | null, b: string | null) => a !== null && b !== null && Date.parse(a) === Date.parse(b);

/**
 * Why `workerId` may not appeal this task now, as `appeal_refusal` decides (role and credit are
 * the server's: the list holds only the Worker's own tasks). The server checks again on submit.
 */
export function appealRefusal(report: AppealableReport, state: WorkerAppeals, workerId: string, now: number): AppealRefusal {
  if ((report.status !== "approved" && report.status !== "rejected") || !report.reviewedAt) return "notEvaluated";
  if (report.status === "approved" && !isPoorRating(state.rules, report.followupRating, report.followupStars)) return "notPoor";
  if (now > Date.parse(report.reviewedAt) + state.rules.days * DAY_MS) return "expired";
  if (state.appeals.some((appeal) => appeal.reportId === report.id && (appeal.status === "open" || sameTime(appeal.appealedReviewedAt, report.reviewedAt)))) return "alreadyAppealed";
  const week = appealWeekStart(now);
  if (state.appeals.some((appeal) => appeal.workerId === workerId && appeal.weekStart === week)) return "weekly";
  return "ok";
}

/** The latest appeal on this task, if any (newest first). */
export function latestAppeal(state: WorkerAppeals, reportId: string): ReportAppeal | null {
  let latest: ReportAppeal | null = null;
  for (const appeal of state.appeals) {
    if (appeal.reportId === reportId && (!latest || Date.parse(appeal.createdAt) > Date.parse(latest.createdAt))) latest = appeal;
  }
  return latest;
}
