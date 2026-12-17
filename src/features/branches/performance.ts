import { completionIn, completionOf } from "../monitor/admin-dashboard";

/**
 * Branch performance for the Admin branch directory (pure, no I/O).
 *
 * User decision 2026-12-13: completion is a rolling 30-day rate, recalculated
 * every day: of the maintenance cards a branch handled in the last 30 days
 * (open at some point in the window), the share closed in it. This is the
 * Admin dashboard's "Completion by branch" (month) rule (`completionIn`), so
 * both pages always agree. The Admin also sees the trend: the rate for the
 * previous 30 days, and the rate as it stood at the end of each of the last
 * 30 days.
 */

const DAY_MS = 24 * 60 * 60_000;
export const COMPLETION_WINDOW_DAYS = 30;
/** Daily points in the trend (one per day, the last one is today). */
export const COMPLETION_TREND_DAYS = 30;
/** Cards closed before this many days ago can no longer affect any figure here. */
export const COMPLETION_LOOKBACK_DAYS = COMPLETION_WINDOW_DAYS + COMPLETION_TREND_DAYS;

export type PerformanceCard = Readonly<{ branchId: string; openedAt: string; closedAt: string | null }>;

/** The rolling rate as it stood at `at` (epoch ms): null when the branch handled no cards in the window. */
export type CompletionDay = Readonly<{ at: number; handled: number; completed: number; rate: number | null }>;

export type BranchPerformance = Readonly<{
  /** The last 30 days, ending now. */
  rate: number | null;
  handled: number;
  completed: number;
  /** The 30 days before that. */
  previousRate: number | null;
  /** Percentage points against the previous 30 days; null when either has no cards. */
  change: number | null;
  /** Oldest first, one point per day, ending now. */
  daily: CompletionDay[];
}>;

/**
 * Handled and completed counts behind one branch's figures: one per trend day (oldest first, the
 * last window ends now) and the previous window. Computed here from cards (`branchPerformance`)
 * or read as totals from the database (`branch_directory_stats`, 2026-12-17); both give the same figures.
 */
export type CompletionCounts = Readonly<{
  daily: readonly Readonly<{ handled: number; completed: number }>[];
  previous: Readonly<{ handled: number; completed: number }>;
}>;

/** The figures shown for a branch, from its counts. */
export function performanceFromCounts(counts: CompletionCounts, now: number): BranchPerformance {
  const daily = counts.daily.map((day, index): CompletionDay => ({
    at: now - (counts.daily.length - 1 - index) * DAY_MS,
    ...completionOf(day.handled, day.completed),
  }));
  const current = daily.at(-1) ?? { ...completionOf(0, 0), at: now };
  const previous = completionOf(counts.previous.handled, counts.previous.completed);
  return {
    rate: current.rate,
    handled: current.handled,
    completed: current.completed,
    previousRate: previous.rate,
    change: current.rate !== null && previous.rate !== null ? current.rate - previous.rate : null,
    daily,
  };
}

export function branchPerformance(cards: readonly PerformanceCard[], branchIds: readonly string[], now: number): Map<string, BranchPerformance> {
  const byBranch = new Map<string, PerformanceCard[]>(branchIds.map((id) => [id, []]));
  for (const card of cards) byBranch.get(card.branchId)?.push(card);
  const window = COMPLETION_WINDOW_DAYS * DAY_MS;
  const result = new Map<string, BranchPerformance>();
  for (const [branchId, own] of byBranch) {
    const daily = Array.from({ length: COMPLETION_TREND_DAYS }, (_, index) => {
      const at = now - (COMPLETION_TREND_DAYS - 1 - index) * DAY_MS;
      return completionIn(own, at - window, at);
    });
    result.set(branchId, performanceFromCounts({ daily, previous: completionIn(own, now - 2 * window, now - window - 1) }, now));
  }
  return result;
}

/** Worker accounts per branch, by the server-held branch (`app_metadata.branch_id`) that the branch team panel uses. */
export function countWorkersByBranch(users: readonly Readonly<{ role: string | null; branchId: string | null }>[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const user of users) if (user.role === "worker" && user.branchId) counts.set(user.branchId, (counts.get(user.branchId) ?? 0) + 1);
  return counts;
}

/**
 * The Supervisor ids shown for a branch in the directory (2026-12-13): the
 * branch's assigned supervisor; when none is assigned, the supervisors the
 * branch page's team panel shows (its vehicles' supervisors, then Supervisor
 * accounts held on the branch), without duplicates. Ids without a label (not
 * a Supervisor account) are left out.
 */
export function shownSupervisors(
  assigned: string | null,
  fallback: readonly string[],
  labels: ReadonlyMap<string, string>,
): string[] {
  const ids = assigned ? [assigned] : [...new Set(fallback)];
  return ids.filter((id) => labels.has(id));
}
