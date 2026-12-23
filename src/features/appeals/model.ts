import type { TaskType, TaskTypeNames } from "@/features/work/model";

/**
 * Appeals against an evaluation (user decisions 2026-12-22, M3; migrations 20261223110000, 20261223180000).
 *
 * A Worker credited with a task may always appeal Follow-up's decision on it, approved or rejected: no
 * threshold, time or weekly limit (user decision 2026-12-23). Only one appeal per task is open at a time.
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
export const APPEAL_REFUSALS = ["ok", "role", "notFound", "notEvaluated", "alreadyAppealed"] as const;
export type AppealRefusal = (typeof APPEAL_REFUSALS)[number];

export type AppealError = Exclude<AppealRefusal, "ok"> | "reason" | "invalid" | "notOpen" | "changed" | "forbidden" | "failed";
const APPEAL_ERRORS: ReadonlySet<string> = new Set<AppealError>(["role", "notFound", "notEvaluated", "alreadyAppealed", "reason", "invalid", "notOpen", "changed", "forbidden", "failed"]);

export const APPEAL_REASON_MIN = 10;
export const APPEAL_REASON_MAX = 1000;
export const APPEAL_NOTE_MIN = 2;
export const APPEAL_NOTE_MAX = 1000;

/** One appeal, as a credited Worker sees it. */
export type ReportAppeal = Readonly<{
  id: string;
  reportId: string;
  /** Who appealed (one of the credited Workers). */
  workerId: string;
  status: AppealStatus;
  reason: string;
  decisionNote: string | null;
  decidedAt: string | null;
  rereviewedAt: string | null;
  createdAt: string;
}>;

/** A Worker's appeals: theirs and those on tasks they are credited with. */
export type WorkerAppeals = Readonly<{ appeals: readonly ReportAppeal[] }>;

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

type AppealableReport = Readonly<{ id: string; status: string; reviewedAt: string | null }>;

/**
 * Why the Worker may not appeal this task now, as `appeal_refusal` decides (role and credit are
 * the server's: the list holds only the Worker's own tasks). The server checks again on submit.
 */
export function appealRefusal(report: AppealableReport, state: WorkerAppeals): AppealRefusal {
  if ((report.status !== "approved" && report.status !== "rejected") || !report.reviewedAt) return "notEvaluated";
  if (state.appeals.some((appeal) => appeal.reportId === report.id && appeal.status === "open")) return "alreadyAppealed";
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
