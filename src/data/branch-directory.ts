export type BranchRegion = "north" | "riyadh" | "jawf" | "east" | "makkah";
export type BranchStatus = "active" | "attention";

export type BranchDirectoryRow = Readonly<{
  name: string;
  region: BranchRegion;
  supervisor: string;
  workers: number;
  vehicles: number;
  operationalVehicles?: number;
  inMaintenanceVehicles?: number;
  delayedVehicles?: number;
  openCards: number;
  workshop: string;
  completion: number;
  totalCost?: number | null;
  paid?: number | null;
  remaining?: number | null;
  status: BranchStatus;
}>;

/** No live branch source is configured yet; keep the directory free of prototype records. */
export const branchDirectoryRows: readonly BranchDirectoryRow[] = [];
