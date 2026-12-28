import { addDays, riyadhDateKey, riyadhDayStart } from "../reports/model";

/**
 * Branch completion (نسبة الإنجاز), pure, no I/O. User request 2026-12-28: the full picture of a
 * branch, from everyone who works in it (Maintenance Supervisor, Worker, Driver, Car Wash), not
 * only its maintenance cards. Work done with no delay and no problem raises the branch; work with
 * a delay or a problem lowers it.
 *
 * - An operation is a maintenance card, an assigned task (with its trips), a task a Worker started
 *   themselves, or a trip of its own. Each counts once, and all count the same.
 * - `clean`: finished in the window with no delay and no problem. `issues`: finished in it with
 *   one. `late`: still open at its end and already late or with a problem.
 * - Quality = clean ÷ (clean + issues + late). Open work that is not late does not count yet.
 * - The dashboard's rate is earned day by day (user request 2026-12-28): quality × the days of the
 *   week, month or year begun so far ÷ all its days. Perfect work reaches 100% on the last day,
 *   never before it: on Monday, the third day of a week, the most is 43%. The branch directory and the
 *   branch page show the quality of a rolling 30 days, a period that is always complete.
 * - What a delay or a problem is, is decided in the database (`branch_operation_results`,
 *   migration 20261228170000), from the rules each part of the system already applies.
 * - The change compares with the period before: on the dashboard, with the same point in it.
 */

/** Who did the work, in display order. */
export const OPERATION_ROLES = ["supervisor", "worker", "driver", "carwash"] as const;
export type OperationRole = (typeof OPERATION_ROLES)[number];

/** Results of one branch and role in one window (`slot`: its position in the windows asked for). */
export type OperationCount = Readonly<{ branchId: string; role: string; slot: number; clean: number; issues: number; late: number }>;

/** `handled`: every operation counted; `completed`: those finished with no delay and no problem. */
export type CompletionResult = Readonly<{ handled: number; completed: number; rate: number | null }>;
export type RoleResult = CompletionResult & Readonly<{ role: OperationRole }>;

/** A window, both ends included, in epoch ms. */
export type OperationWindow = Readonly<{ from: number; to: number }>;

const DAY_MS = 24 * 60 * 60_000;

/** The result of these counts; no work → no rate. `share`: how much of the period has passed (0–1). */
export function completionOf(handled: number, completed: number, share = 1): CompletionResult {
  return { handled, completed, rate: handled > 0 ? Math.round((completed / handled) * share * 100) : null };
}

/** Every operation of the rows in one window. */
export function resultIn(rows: readonly OperationCount[], slot: number, share = 1): CompletionResult {
  let handled = 0;
  let completed = 0;
  for (const row of rows) {
    if (row.slot !== slot) continue;
    handled += row.clean + row.issues + row.late;
    completed += row.clean;
  }
  return completionOf(handled, completed, share);
}

/** A window's result with its change, in percentage points, against another (both with the same share); null when either has no work. */
export function currentResults(rows: readonly OperationCount[], slot: number, before: number, share = 1): CompletionResult & Readonly<{ previousRate: number | null; change: number | null }> {
  const current = resultIn(rows, slot, share);
  const previousRate = resultIn(rows, before, share).rate;
  return { ...current, previousRate, change: current.rate !== null && previousRate !== null ? current.rate - previousRate : null };
}

/** One window's result per role; roles without work in it are left out. */
export function roleResults(rows: readonly OperationCount[], slot: number): RoleResult[] {
  return OPERATION_ROLES.flatMap((role) => {
    const result = resultIn(rows.filter((row) => row.role === role), slot);
    return result.handled > 0 ? [{ role, ...result }] : [];
  });
}

/** The database's packed answer: [branch, role, window, clean, issues, late] per row. */
export function unpackOperations(value: unknown): OperationCount[] {
  if (!Array.isArray(value)) throw new Error("operation results: not a list");
  return value.map((row) => {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string" || !row.slice(2, 6).every(Number.isInteger) || row.length !== 6) throw new Error("operation results: bad row");
    const [branchId, role, slot, clean, issues, late] = row as [string, string, number, number, number, number];
    return { branchId, role, slot, clean, issues, late };
  });
}

// ── The dashboard's windows ─────────────────────────────────────────────────

export const COMPLETION_PERIODS = ["week", "month", "year"] as const;
export type CompletionPeriod = (typeof COMPLETION_PERIODS)[number];
/** The trend: a week by day, a month in 6 parts (to day 5, 10, 15, 20, 25 and its last), a year by month. */
export const TREND_SLOTS: Readonly<Record<CompletionPeriod, number>> = { week: 7, month: 6, year: 12 };

const dayStart = (key: string) => riyadhDayStart(key)!;
const dateKey = (year: number, month: number, day = 1) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const nextMonth = (year: number, month: number) => (month === 12 ? dateKey(year + 1, 1) : dateKey(year, month + 1));

/** Day keys in Saudi time: the first day, the first day after the end, and the first day of the period before. A week is Saturday to Friday (user decision 2026-12-28). */
function periodKeys(period: CompletionPeriod, now: number): Readonly<{ start: string; end: string; previous: string }> {
  const today = riyadhDateKey(now);
  const [year, month] = today.split("-").map(Number);
  if (period === "week") {
    const start = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 1) % 7));
    return { start, end: addDays(start, 7), previous: addDays(start, -7) };
  }
  if (period === "month") return { start: dateKey(year, month), end: nextMonth(year, month), previous: month === 1 ? dateKey(year - 1, 12) : dateKey(year, month - 1) };
  return { start: dateKey(year, 1), end: dateKey(year + 1, 1), previous: dateKey(year - 1, 1) };
}

const daysBetween = (start: string, end: string) => Math.round((dayStart(end) - dayStart(start)) / DAY_MS);

/** How far a period has come: `day` counts today, so the last day is `days` of `days`. */
export type PeriodProgress = Readonly<{ day: number; days: number }>;

export function periodProgress(period: CompletionPeriod, now: number): PeriodProgress {
  const { start, end } = periodKeys(period, now);
  return { day: daysBetween(start, riyadhDateKey(now)) + 1, days: daysBetween(start, end) };
}

/** Where each trend part ends (the first day after it), oldest first. */
function trendEnds(period: CompletionPeriod, now: number): string[] {
  const { start, end } = periodKeys(period, now);
  if (period === "week") return Array.from({ length: 7 }, (_, index) => addDays(start, index + 1));
  if (period === "month") return [5, 10, 15, 20, 25].map((day) => addDays(start, day)).concat(end);
  const year = Number(start.slice(0, 4));
  return Array.from({ length: 12 }, (_, index) => nextMonth(year, index + 1));
}

/** One part of the trend: its last moment, whether it has begun, and how much of the period had passed at its end (or by now). */
export type TrendPart = Readonly<{ start: number; end: number; begun: boolean; share: number }>;

export function trendParts(period: CompletionPeriod, now: number): TrendPart[] {
  const { start } = periodKeys(period, now);
  const { day, days } = periodProgress(period, now);
  const ends = trendEnds(period, now);
  return ends.map((end, index) => {
    const from = dayStart(index === 0 ? start : ends[index - 1]);
    return { start: from, end: dayStart(end) - 1, begun: from <= now, share: Math.min(daysBetween(start, end), day) / days };
  });
}

/** The window of the period before, up to the same point. */
export function previousSlot(period: CompletionPeriod): number {
  return COMPLETION_PERIODS.length + COMPLETION_PERIODS.indexOf(period);
}

/** The window from a period's start to the end of one of its trend parts. */
export function trendSlot(period: CompletionPeriod, index: number): number {
  const before = COMPLETION_PERIODS.slice(0, COMPLETION_PERIODS.indexOf(period)).reduce((sum, key) => sum + TREND_SLOTS[key], 0);
  return 2 * COMPLETION_PERIODS.length + before + index;
}

/** Each period so far, each period before it up to the same point, then every period from its start to the end of each trend part. */
export function completionWindows(now: number): OperationWindow[] {
  const starts = COMPLETION_PERIODS.map((period) => dayStart(periodKeys(period, now).start));
  return [
    ...starts.map((from) => ({ from, to: now })),
    ...COMPLETION_PERIODS.map((period, at) => {
      const from = dayStart(periodKeys(period, now).previous);
      // A shorter month before ends at its own end.
      return { from, to: Math.min(from + (now - starts[at]), starts[at] - 1) };
    }),
    ...COMPLETION_PERIODS.flatMap((period, at) => trendParts(period, now).map((part) => ({ from: starts[at], to: Math.min(part.end, now) }))),
  ];
}
