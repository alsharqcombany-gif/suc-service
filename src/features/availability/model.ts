import { locales, type Locale } from "../../i18n/config";
import { fillNames } from "../translation/model";

/**
 * Two automatic statuses of every branch-team member (user request 2026-12-20, adjusted the same day):
 * - available: no task or trip under way (`person_busy` in the database);
 * - working: the shift they picked is under way (`person_working`, Asia/Riyadh). Nobody switches it.
 * Only people who are both receive tasks that somebody else did not accept.
 */
export type Availability = Readonly<{
  available: boolean;
  working: boolean;
  /** They have a shift; without one the person is never Working. */
  scheduled: boolean;
  /** When their next shift begins; null without a schedule. */
  nextShiftAt: string | null;
}>;

/** A weekly shift schedule, Saudi time: the days a shift starts on (0 = Sunday) and its hours, "HH:MM". An end before its start is the next day. */
export type ShiftSchedule = Readonly<{ days: readonly number[]; starts: string; ends: string; secondStarts: string | null; secondEnds: string | null }>;

export type ShiftNames = Readonly<Record<Locale, string>>;

/** A shift the Admin defined on their profile; employees pick one of these (migration 20261220210000). */
export type WorkShift = Readonly<{ id: string; names: ShiftNames; schedule: ShiftSchedule }>;

/** A shift as the profile form offers it. */
export type ShiftOption = Readonly<{ id: string; label: string }>;

export type ShiftError = "invalidNames" | "invalidDays" | "invalidHours" | "inUse" | "notFound" | "notOnTeam" | "forbidden" | "failed";

const SHIFT_NAME_MIN = 2;
export const SHIFT_NAME_MAX = 60;

/** The four names of a shift: trimmed, single-spaced, 2–60 characters (mirror of SQL `worker_task_type_names_valid`). */
export function parseShiftNames(raw: unknown): { ok: true; value: ShiftNames } | { ok: false; error: ShiftError } {
  // Typed in one language at least; the rest take it and are translated automatically.
  const source: Record<string, unknown> = fillNames((raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>);
  const names = {} as Record<Locale, string>;
  for (const locale of locales) {
    const value = source[locale];
    const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (name.length < SHIFT_NAME_MIN || name.length > SHIFT_NAME_MAX) return { ok: false, error: "invalidNames" };
    names[locale] = name;
  }
  return { ok: true, value: names };
}

/** "08:00–16:00", and the second period after it. */
export function shiftHours(shift: ShiftSchedule): string {
  return [`${shift.starts}–${shift.ends}`, shift.secondStarts ? `${shift.secondStarts}–${shift.secondEnds}` : null].filter(Boolean).join(" · ");
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validates the Admin's shift form (mirrors the checks of `work_shifts`). The second period is optional, both times or neither. */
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
