import { currentResults, resultIn, roleResults, type CompletionResult, type OperationCount, type OperationWindow, type RoleResult } from "../monitor/operations";

/**
 * Branch performance for the Admin branch directory (pure, no I/O).
 *
 * User decision 2026-12-13: completion is a rolling 30-day rate, recalculated
 * every day. Since 2026-12-28 (user request) it covers all of the branch's
 * work, not only its maintenance cards: the Admin dashboard's "Completion by
 * branch" (month) rule (`monitor/operations.ts`), so both pages always agree.
 * The Admin also sees the trend: the rate for the previous 30 days, and the
 * rate as it stood at the end of each of the last 30 days.
 */

const DAY_MS = 24 * 60 * 60_000;
export const COMPLETION_WINDOW_DAYS = 30;
/** Daily points in the trend (one per day, the last one is today). */
export const COMPLETION_TREND_DAYS = 30;

/** The rolling rate as it stood at `at` (epoch ms): null when the branch had no work counted in the window. */
export type CompletionDay = CompletionResult & Readonly<{ at: number }>;

export type BranchPerformance = CompletionResult & Readonly<{
  /** The 30 days before the last 30. */
  previousRate: number | null;
  /** Percentage points against the previous 30 days; null when either has no work. */
  change: number | null;
  /** Oldest first, one point per day, ending now. */
  daily: CompletionDay[];
  /** The last 30 days per role. */
  roles: RoleResult[];
}>;

const dayEnd = (index: number, now: number) => now - (COMPLETION_TREND_DAYS - 1 - index) * DAY_MS;

/** The rolling window ending on each trend day, oldest first (the last one ends now), then the 30 days before the last window. */
export function performanceWindows(now: number): OperationWindow[] {
  const span = COMPLETION_WINDOW_DAYS * DAY_MS;
  return [
    ...Array.from({ length: COMPLETION_TREND_DAYS }, (_, index) => ({ from: dayEnd(index, now) - span, to: dayEnd(index, now) })),
    { from: now - 2 * span, to: now - span - 1 },
  ];
}

/** Every branch's figures from the results in `performanceWindows(now)`. */
export function branchPerformance(operations: readonly OperationCount[], branchIds: readonly string[], now: number): Map<string, BranchPerformance> {
  const byBranch = new Map<string, OperationCount[]>(branchIds.map((id) => [id, []]));
  for (const row of operations) byBranch.get(row.branchId)?.push(row);
  const latest = COMPLETION_TREND_DAYS - 1;
  return new Map([...byBranch].map(([branchId, own]) => [branchId, {
    ...currentResults(own, latest, COMPLETION_TREND_DAYS),
    daily: Array.from({ length: COMPLETION_TREND_DAYS }, (_, index) => ({ at: dayEnd(index, now), ...resultIn(own, index) })),
    roles: roleResults(own, latest),
  }]));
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
