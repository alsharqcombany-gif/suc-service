export const BRANCH_REGIONS = ["north", "riyadh", "jawf", "east", "makkah"] as const;
export const BRANCH_STATUSES = ["active", "attention", "inactive"] as const;

export type BranchRegion = (typeof BRANCH_REGIONS)[number];
export type BranchStatus = (typeof BRANCH_STATUSES)[number];

/**
 * One row of the Admin branch directory, read from `public.branches` and
 * `branch_operational_summary`. Values without a source yet are null and
 * display as dashes.
 */
export type BranchDirectoryRow = Readonly<{
  id: string;
  name: string;
  region: BranchRegion;
  supervisorId: string | null;
  /** Display name of the supervisor, or "—". */
  supervisor: string;
  maintenanceCenterId: string | null;
  /** Maintenance center name, or "—". */
  workshop: string;
  /** Worker accounts whose server-held branch is this branch; null when they could not be counted. */
  workers: number | null;
  vehicles: number;
  operationalVehicles?: number | null;
  inMaintenanceVehicles?: number | null;
  /** Vehicles with an open delay (maintenance or road, delay monitor 2026-12-13); null when they could not be counted. */
  delayedVehicles?: number | null;
  openCards: number;
  /**
   * Rolling 30-day completion percentage (`features/branches/performance.ts`): null when the
   * branch handled no cards in the window or the figures could not be loaded.
   */
  completion: number | null;
  /** The same rate for the previous 30 days, and the change in percentage points. */
  completionPrevious?: number | null;
  completionChange?: number | null;
  /** The rate as it stood at the end of each of the last 30 days, oldest first; null when not loaded. */
  completionDaily?: readonly Readonly<{ at: number; handled: number; completed: number; rate: number | null }>[] | null;
  totalCost?: number | null;
  paid?: number | null;
  remaining?: number | null;
  status: BranchStatus;
  /** Optimistic-concurrency token for edits. */
  updatedAt: string;
}>;

export type BranchSupervisorOption = Readonly<{ id: string; label: string; assignable: boolean }>;
export type MaintenanceCenterOption = Readonly<{ id: string; name: string }>;
export type BranchOption = Readonly<{ id: string; name: string }>;
