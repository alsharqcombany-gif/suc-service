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

/** The hours of a shift on a day, Saudi time, "HH:MM". An end before its start is the next day. */
export type ShiftHours = Readonly<{ starts: string; ends: string; secondStarts: string | null; secondEnds: string | null }>;

/** A weekly shift schedule: the days a shift starts on (0 = Sunday), its usual hours, and the days with hours of their own. */
export type ShiftSchedule = ShiftHours & Readonly<{ days: readonly number[]; dayHours: Readonly<Record<number, ShiftHours>> }>;

/** The days the shift form offers their own hours for: Friday and Saturday (user request 2026-12-27). */
export const OWN_HOURS_DAYS = [5, 6] as const;

export type ShiftNames = Readonly<Record<Locale, string>>;

/** A shift the Admin defined on their profile; employees pick one of these (migration 20261220210000). */
export type WorkShift = Readonly<{ id: string; names: ShiftNames; schedule: ShiftSchedule }>;

/** A shift as the profile form offers it; `id`: that of a `ShiftChoice`. `chosen`: the special days' hours, when they are what is chosen. */
export type ShiftOption = Readonly<{ id: string; label: string; chosen?: string }>;

/**
 * The period a person works on the days with hours of their own that have two: one of them, never both, the
 * same one on every such day (user request 2026-12-28). The usual hours' second period is worked by everybody.
 */
export type ShiftPeriod = 1 | 2;

/** The shift a person is on; `period` null: not chosen yet, or nothing to choose. */
export type PickedShift = Readonly<{ shift: WorkShift; period: ShiftPeriod | null }>;

/** One way to work a shift, with the hours that leaves. `id`: the shift's, followed by the period when there is one to choose. */
export type ShiftChoice = Readonly<{ id: string; shift: WorkShift; period: ShiftPeriod | null; schedule: ShiftSchedule }>;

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
export function shiftHours(shift: ShiftHours): string {
  return [`${shift.starts}–${shift.ends}`, shift.secondStarts ? `${shift.secondStarts}–${shift.secondEnds}` : null].filter(Boolean).join(" · ");
}

/** Weekday names, Sunday first (2026-12-20 is a Sunday). */
export function weekdayNames(locale: Locale): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(Date.UTC(2026, 11, 20 + day))));
}

/** The days with hours of their own, those with the same hours together. Two `periods`: each person works one of them. */
export function ownHours(shift: ShiftSchedule): { days: number[]; periods: string[] }[] {
  const groups = new Map<string, { days: number[]; periods: string[] }>();
  for (const day of shift.days) {
    const own = shift.dayHours[day];
    if (!own) continue;
    const key = shiftHours(own);
    const group = groups.get(key) ?? { days: [], periods: own.secondStarts ? [`${own.starts}–${own.ends}`, `${own.secondStarts}–${own.secondEnds}`] : [key] };
    group.days.push(day);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The ways to work a shift: one, or one per period when a day with hours of its own has two. */
export function shiftChoices(shift: WorkShift): ShiftChoice[] {
  const { schedule } = shift;
  if (!Object.values(schedule.dayHours).some((own) => own.secondStarts)) return [{ id: shift.id, shift, period: null, schedule }];
  return ([1, 2] as const).map((period) => ({
    id: `${shift.id}:${period}`, shift, period,
    schedule: { ...schedule, dayHours: Object.fromEntries(Object.entries(schedule.dayHours).map(([day, own]) => {
      const second = period === 2 && own.secondStarts && own.secondEnds;
      return [day, { starts: second ? own.secondStarts : own.starts, ends: second ? own.secondEnds : own.ends, secondStarts: null, secondEnds: null }];
    })) },
  }));
}

/** The choice with this id, from the browser; undefined when there is none, also for a shift sent without its period. */
export function findShiftChoice(shifts: readonly WorkShift[], id: unknown): ShiftChoice | undefined {
  return shifts.flatMap(shiftChoices).find((choice) => choice.id === id);
}

/** How a person works the shift they are on; null while they still have a period to choose. */
export function pickedChoice(picked: PickedShift): ShiftChoice | null {
  const choices = shiftChoices(picked.shift);
  return choices.find((choice) => choice.period === null || choice.period === picked.period) ?? null;
}

/** A choice as a list shows it: the shift's name (`tx`: translated) and its hours. */
export function shiftOption(choice: ShiftChoice, locale: Locale, tx: (text: string) => string): ShiftOption {
  const label = `${tx(choice.shift.names[locale])} · ${shiftSummary(choice.schedule, locale)}`;
  return { id: choice.id, label, ...(choice.period ? { chosen: ownHoursTexts(choice.schedule, locale).join(" | ") } : {}) };
}

/** Isolated left-to-right, so a range is not reversed in Arabic and Urdu. */
const isolate = (hours: string) => `\u2066${hours}\u2069`;

/** Each special day and its hours, in plain text. */
function ownHoursTexts(shift: ShiftSchedule, locale: Locale): string[] {
  const names = weekdayNames(locale);
  return ownHours(shift).map(({ days, periods }) => `${days.map((day) => names[day]).join(" · ")}: ${isolate(periods.join(" · "))}`);
}

/** A shift's hours in one line of plain text, for a list of choices: the usual ones, then each special day. */
export function shiftSummary(shift: ShiftSchedule, locale: Locale): string {
  return [isolate(shiftHours(shift)), ...ownHoursTexts(shift, locale)].join(" | ");
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The hours of a day; null when they are not valid. The second period is optional, both times or neither. */
function parseHours(raw: unknown): ShiftHours | null {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const clock = (value: unknown) => (typeof value === "string" && CLOCK.test(value) ? value : null);
  const starts = clock(source.starts);
  const ends = clock(source.ends);
  if (!starts || !ends || starts === ends) return null;
  const split = Boolean(source.secondStarts || source.secondEnds);
  const secondStarts = split ? clock(source.secondStarts) : null;
  const secondEnds = split ? clock(source.secondEnds) : null;
  if (split && (!secondStarts || !secondEnds || secondStarts === secondEnds)) return null;
  return { starts, ends, secondStarts, secondEnds };
}

/** Validates the Admin's shift form (mirrors the checks of `work_shifts`). Hours sent for a day that is not a work day are left out. */
export function parseShift(raw: unknown): { ok: true; value: ShiftSchedule } | { ok: false; error: ShiftError } {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = Array.isArray(source.days) ? [...new Set(source.days)].sort() : [];
  if (days.length === 0 || days.some((day) => !Number.isInteger(day) || (day as number) < 0 || (day as number) > 6)) return { ok: false, error: "invalidDays" };
  const hours = parseHours(source);
  if (!hours) return { ok: false, error: "invalidHours" };
  const own = (source.dayHours && typeof source.dayHours === "object" ? source.dayHours : {}) as Record<string, unknown>;
  const dayHours: Record<number, ShiftHours> = {};
  for (const day of days as number[]) {
    if (own[day] === undefined || own[day] === null) continue;
    const parsed = parseHours(own[day]);
    if (!parsed) return { ok: false, error: "invalidHours" };
    dayHours[day] = parsed;
  }
  return { ok: true, value: { days: days as number[], ...hours, dayHours } };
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
