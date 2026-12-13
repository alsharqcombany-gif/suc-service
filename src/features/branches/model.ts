import { BRANCH_REGIONS, BRANCH_STATUSES, type BranchRegion, type BranchStatus } from "../../data/branch-directory";

/**
 * Branch input validation shared by the server actions. The database enforces
 * the same limits (CHECK constraints, unique name, supervisor trigger, RLS);
 * this layer gives clear errors before a round trip.
 */

export type BranchFormError = "invalid" | "duplicate" | "invalidSupervisor" | "supervisorTaken" | "inUse" | "conflict" | "forbidden" | "failed";

export type BranchInput = Readonly<{
  id: string | null;
  name: string;
  region: BranchRegion;
  status: BranchStatus;
  supervisorId: string | null;
  /** Free text: an existing center is reused by name (case-insensitive), otherwise one is created. */
  maintenanceCenterName: string | null;
  /** Required when editing: the row's `updated_at` as loaded. */
  expectedUpdatedAt: string | null;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export function isBranchRegion(value: string): value is BranchRegion {
  return BRANCH_REGIONS.some((region) => region === value);
}

export function isBranchStatus(value: string): value is BranchStatus {
  return BRANCH_STATUSES.some((status) => status === value);
}

/** Collapses inner whitespace and trims, so "  عرعر   الخمسين " matches "عرعر الخمسين". */
export function normalizeName(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function sameName(a: string, b: string): boolean {
  return normalizeName(a).toLowerCase() === normalizeName(b).toLowerCase();
}

export function parseBranchInput(input: {
  id: string; name: string; region: string; status: string; supervisorId: string; maintenanceCenterName: string; expectedUpdatedAt: string;
}): { branch: BranchInput } | { error: BranchFormError } {
  const id = input.id.trim() || null;
  const name = normalizeName(input.name);
  const supervisorId = input.supervisorId.trim() || null;
  const maintenanceCenterName = normalizeName(input.maintenanceCenterName) || null;
  const expectedUpdatedAt = input.expectedUpdatedAt.trim() || null;

  if (id !== null && !isUuid(id)) return { error: "invalid" };
  if (id !== null && (expectedUpdatedAt === null || Number.isNaN(Date.parse(expectedUpdatedAt)))) return { error: "invalid" };
  if (name.length < 2 || name.length > 100) return { error: "invalid" };
  if (!isBranchRegion(input.region) || !isBranchStatus(input.status)) return { error: "invalid" };
  if (supervisorId !== null && !isUuid(supervisorId)) return { error: "invalidSupervisor" };
  if (maintenanceCenterName !== null && (maintenanceCenterName.length < 2 || maintenanceCenterName.length > 150)) return { error: "invalid" };

  return { branch: { id, name, region: input.region, status: input.status, supervisorId, maintenanceCenterName, expectedUpdatedAt } };
}

/** Status a branch gets when it is (re)activated or deactivated from the row action. */
export function toggledStatus(active: boolean): BranchStatus {
  return active ? "active" : "inactive";
}

/**
 * One supervisor per branch (user rule 2026-12-13): the other branch a
 * supervisor already leads, or null. `branchId` is the branch being saved
 * (null when creating), which may keep its own supervisor.
 */
export function supervisorTakenBy<T extends Readonly<{ id: string; supervisorId: string | null }>>(
  branches: readonly T[],
  supervisorId: string | null,
  branchId: string | null,
): T | null {
  if (supervisorId === null) return null;
  return branches.find((branch) => branch.id !== branchId && branch.supervisorId === supervisorId) ?? null;
}
