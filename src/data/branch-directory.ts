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
  /** No trusted source for branch staff yet. */
  workers: number | null;
  vehicles: number;
  operationalVehicles?: number | null;
  inMaintenanceVehicles?: number | null;
  /** The definition of "delayed" is still open. */
  delayedVehicles?: number | null;
  openCards: number;
  /** The definition of completion is still open. */
  completion: number | null;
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
