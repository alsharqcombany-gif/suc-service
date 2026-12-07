/**
 * Worker work reports (user decision 2026-12-07, following the Follow-up
 * prototype's Worker Evaluation): a Worker records a completed job with one
 * photo; Follow-up approves or rejects it once. The decision is final.
 */

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export const WORK_STATUSES = ["pending", "approved", "rejected"] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

export type WorkDecision = Exclude<WorkStatus, "pending">;

export const TITLE_MAX = 150;
export const NOTES_MAX = 1000;
export const REVIEW_NOTE_MAX = 500;
export const DURATION_MAX_MINUTES = 24 * 60;
/** How far back a job may be dated. */
export const COMPLETED_MAX_AGE_DAYS = 30;
/** Clock-skew allowance for "completed at" (the database allows 5 minutes). */
const FUTURE_ALLOWANCE_MS = 2 * 60_000;

export type WorkError = "invalidTitle" | "invalidDifficulty" | "invalidDuration" | "invalidCompletedAt" | "invalidNotes" | "invalidVehicle" | "invalidFile" | "tooLarge" | "forbidden" | "failed";
export type ReviewError = "invalid" | "notFound" | "alreadyReviewed" | "ownWork" | "forbidden" | "failed";

export type WorkInput = Readonly<{ title: string; difficulty: Difficulty; durationMinutes: number; completedAt: string; notes: string | null; vehicleId: string | null }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Validates the Worker's form. `completedAt` is a Saudi-time
 * `datetime-local` value (YYYY-MM-DDTHH:mm); it may not be in the future or
 * more than COMPLETED_MAX_AGE_DAYS old.
 */
export function parseWorkInput(raw: Readonly<Record<string, unknown>>, now: number): { ok: true; value: WorkInput } | { ok: false; error: WorkError } {
  const title = text(raw.title).replace(/\s+/g, " ");
  if (title.length < 2 || title.length > TITLE_MAX) return { ok: false, error: "invalidTitle" };

  const difficulty = text(raw.difficulty);
  if (!(DIFFICULTIES as readonly string[]).includes(difficulty)) return { ok: false, error: "invalidDifficulty" };

  const durationText = text(raw.durationMinutes);
  const durationMinutes = Number(durationText);
  if (!/^\d{1,4}$/.test(durationText) || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > DURATION_MAX_MINUTES) {
    return { ok: false, error: "invalidDuration" };
  }

  const local = text(raw.completedAt);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) return { ok: false, error: "invalidCompletedAt" };
  const [, y, mo, d, h, mi] = match.map(Number);
  // Saudi time is UTC+3 all year.
  const completed = Date.UTC(y, mo - 1, d, h - 3, mi);
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) {
    return { ok: false, error: "invalidCompletedAt" };
  }
  if (completed > now + FUTURE_ALLOWANCE_MS || completed < now - COMPLETED_MAX_AGE_DAYS * 86_400_000) return { ok: false, error: "invalidCompletedAt" };

  const notes = text(raw.notes);
  if (notes.length > NOTES_MAX) return { ok: false, error: "invalidNotes" };

  const vehicleId = text(raw.vehicleId);
  if (vehicleId && !UUID.test(vehicleId)) return { ok: false, error: "invalidVehicle" };

  return {
    ok: true,
    value: { title, difficulty: difficulty as Difficulty, durationMinutes, completedAt: new Date(completed).toISOString(), notes: notes || null, vehicleId: vehicleId ? vehicleId.toLowerCase() : null },
  };
}

export function parseDecision(value: unknown): WorkDecision | null {
  return value === "approved" || value === "rejected" ? value : null;
}

/** Optional reviewer note: trimmed, at most REVIEW_NOTE_MAX characters; empty means none. */
export function parseReviewNote(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const note = value.trim();
  if (note.length > REVIEW_NOTE_MAX) return { ok: false };
  return { ok: true, value: note || null };
}

export type WorkReport = Readonly<{
  id: string;
  workerId: string;
  title: string;
  difficulty: Difficulty;
  durationMinutes: number;
  completedAt: string;
  notes: string | null;
  vehicle: string | null;
  status: WorkStatus;
  reviewNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  photoUrl: string | null;
}>;

export type WorkerSummary = Readonly<{ id: string; name: string; branch: string | null; pending: number; total: number }>;

/** Pending first (oldest first), then decided (newest decision first). */
export function sortForReview(reports: readonly WorkReport[]): WorkReport[] {
  return [...reports].sort((a, b) => {
    if ((a.status === "pending") !== (b.status === "pending")) return a.status === "pending" ? -1 : 1;
    if (a.status === "pending") return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return Date.parse(b.reviewedAt ?? b.createdAt) - Date.parse(a.reviewedAt ?? a.createdAt);
  });
}

/** Workers with work waiting first, then by name. */
export function sortWorkers(workers: readonly WorkerSummary[], locale: string): WorkerSummary[] {
  return [...workers].sort((a, b) => Number(b.pending > 0) - Number(a.pending > 0) || b.pending - a.pending || a.name.localeCompare(b.name, locale));
}
