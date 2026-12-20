/**
 * Two automatic statuses of a Worker or Driver (user request 2026-12-20, adjusted the same day):
 * - available: no task or trip under way (`person_busy` in the database);
 * - working: their assigned shift is under way (`person_working`, Asia/Riyadh). Nobody switches it.
 * Only people who are both receive tasks that somebody else did not accept.
 */
export type Availability = Readonly<{
  available: boolean;
  working: boolean;
  /** A shift schedule is assigned; without one the person is never Working. */
  scheduled: boolean;
  /** When their next shift begins; null without a schedule. */
  nextShiftAt: string | null;
}>;

/** A weekly shift schedule, Saudi time: the days a shift starts on (0 = Sunday) and its hours, "HH:MM". An end before its start is the next day. */
export type ShiftSchedule = Readonly<{ days: readonly number[]; starts: string; ends: string; secondStarts: string | null; secondEnds: string | null }>;

export type ShiftError = "invalidDays" | "invalidHours" | "notFound" | "forbidden" | "failed";

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validates the Admin's shift form (mirrors the checks of `person_shifts`). The second period is optional, both times or neither. */
export function parseShift(raw: unknown): { ok: true; value: ShiftSchedule } | { ok: false; error: ShiftError } {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = Array.isArray(source.days) ? [...new Set(source.days)].sort() : [];
  if (days.length === 0 || days.some((day) => !Number.isInteger(day) || (day as number) < 0 || (day as number) > 6)) return { ok: false, error: "invalidDays" };
  const clock = (value: unknown) => (typeof value === "string" && CLOCK.test(value) ? value : null);
  const starts = clock(source.starts);
  const ends = clock(source.ends);
  if (!starts || !ends || starts === ends) return { ok: false, error: "invalidHours" };
  const split = Boolean(source.secondStarts || source.secondEnds);
  const secondStarts = split ? clock(source.secondStarts) : null;
  const secondEnds = split ? clock(source.secondEnds) : null;
  if (split && (!secondStarts || !secondEnds || secondStarts === secondEnds)) return { ok: false, error: "invalidHours" };
  return { ok: true, value: { days: days as number[], starts, ends, secondStarts, secondEnds } };
}

/**
 * What keeps a Worker or Driver on their task card: their own task in progress, an assigned task they
 * accepted or started, or an open trip (`taskId`: the assigned task a trip serves).
 */
export type ActiveTask = Readonly<{ kind: "work" | "assigned" | "trip"; id: string; taskId: string | null }>;

/** Roles limited to their active task. */
export function limitedByActiveTask(role: string | null | undefined): boolean {
  return role === "worker" || role === "driver";
}
