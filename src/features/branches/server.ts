import "server-only";
import { delayedVehicleCounts } from "@/features/delays/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize, serverBranchId } from "@/features/auth/session";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { isBannedUntil } from "@/features/view-as/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isSakakaBranchName } from "@/lib/roles";
import type {
  BranchDirectoryRow,
  BranchOption,
  BranchSupervisorOption,
  MaintenanceCenterOption,
} from "@/data/branch-directory";
import { isBranchRegion, isBranchStatus } from "./model";
import { branchPerformance, countWorkersByBranch, performanceFromCounts, shownSupervisors, COMPLETION_LOOKBACK_DAYS, COMPLETION_TREND_DAYS, COMPLETION_WINDOW_DAYS, type BranchPerformance, type PerformanceCard } from "./performance";
import { loadAccounts } from "@/features/auth/account-directory";
import { readAll } from "@/lib/supabase/read-all";

/**
 * Branch data access. Every query runs with the signed-in user's session
 * (publishable key + auth cookie), never the secret key, so the RLS policies
 * in supabase/migrations/20261205230000_branches_rls.sql apply on top of the
 * app's own permission checks.
 */

export type BranchLoadFailure = "forbidden" | "notConfigured" | "unavailable";

export type BranchDirectoryData = Readonly<{
  rows: BranchDirectoryRow[];
  supervisors: BranchSupervisorOption[];
  centers: MaintenanceCenterOption[];
}>;

/** PostgREST / Postgres codes meaning the branch schema or its grants are not installed. */
const MISSING_SCHEMA_CODES = new Set(["PGRST205", "PGRST202", "42P01", "42883"]);

export class BranchStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    // Codes only: PostgREST messages may echo submitted values.
    super(`branches ${operation} failed (${code ?? "unknown"})`);
    this.name = "BranchStoreError";
    this.code = code;
  }
}

export function failureReason(error: unknown): BranchLoadFailure {
  if (error instanceof BranchStoreError && error.code === "42501") return "forbidden";
  if (error instanceof BranchStoreError && error.code !== undefined && MISSING_SCHEMA_CODES.has(error.code)) return "notConfigured";
  return "unavailable";
}

/** Structured, payload-free error line. */
export function reportBranchError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `branches:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type BranchRow = {
  id: string;
  name: string;
  region: string;
  status: string;
  supervisor_id: string | null;
  maintenance_center_id: string | null;
  updated_at: string;
  maintenance_center: { name: string } | null;
};

type SummaryRow = {
  branch_id: string;
  vehicles: number;
  operational_vehicles: number;
  in_maintenance_vehicles: number;
  open_cards: number;
  estimated_cost_sar: number | string | null;
  paid_sar: number | string | null;
};

type SupervisorRow = { id: string; full_name: string | null; username: string | null; assignable: boolean };

function toNumber(value: number | string | null): number | null {
  if (value === null) return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

export async function fetchSupervisorOptions(client: SupabaseClient): Promise<BranchSupervisorOption[]> {
  const { data, error } = await client.rpc("branch_supervisor_options");
  if (error) throw new BranchStoreError("supervisors", error.code);
  return ((data ?? []) as SupervisorRow[]).map((row) => ({
    id: row.id,
    label: row.full_name ?? row.username ?? "—",
    assignable: row.assignable,
  }));
}

export async function fetchMaintenanceCenters(client: SupabaseClient): Promise<MaintenanceCenterOption[]> {
  const { data, error } = await client.from("maintenance_centers").select("id,name").order("name").limit(1000);
  if (error) throw new BranchStoreError("centers", error.code);
  return (data ?? []) as MaintenanceCenterOption[];
}

const DAY_MS = 24 * 60 * 60_000;
const PAGE = 1000;

function reportDirectoryError(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `branches:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

type StaffByBranch = { workers: Map<string, number>; supervisors: Map<string, string[]> };

/** Active Worker counts and Supervisor accounts per server-held branch (disabled accounts are not counted). Caller authorized `branches:manage`. */
async function staffByBranch(now: number): Promise<StaffByBranch> {
  const client = createSupabaseAdminClient();
  const users: { id: string; role: string | null; branchId: string | null }[] = [];
  const accounts = await loadAccounts(client, { roles: ["worker", "supervisor"] }).catch((error: { code?: string }) => { throw new BranchStoreError("workers", error.code); });
  for (const user of accounts) {
    if (isBannedUntil(user.banned_until, now)) continue;
    users.push({ id: user.id, role: resolveRoleFromAppMetadata(user.app_metadata), branchId: serverBranchId(user.app_metadata) });
  }
  const supervisors = new Map<string, string[]>();
  for (const user of users) if (user.role === "supervisor" && user.branchId) supervisors.set(user.branchId, [...(supervisors.get(user.branchId) ?? []), user.id]);
  return { workers: countWorkersByBranch(users), supervisors };
}

/** Rolling completion per branch from the cards that can affect it (`performance.ts`). Caller authorized `branches:manage`. */
async function performanceOf(branchIds: readonly string[], now: number): Promise<Map<string, BranchPerformance>> {
  const client = createSupabaseAdminClient();
  const since = new Date(now - COMPLETION_LOOKBACK_DAYS * DAY_MS).toISOString();
  const cards: PerformanceCard[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from("maintenance_cards").select("id,branch_id,opened_at,closed_at").eq("is_test", false)
      .lte("opened_at", new Date(now).toISOString()).or(`closed_at.is.null,closed_at.gte."${since}"`)
      .order("id").range(from, from + PAGE - 1);
    if (error) throw new BranchStoreError("performance", error.code);
    const rows = (data ?? []) as { branch_id: string; opened_at: string; closed_at: string | null }[];
    for (const row of rows) cards.push({ branchId: row.branch_id, openedAt: row.opened_at, closedAt: row.closed_at });
    if (rows.length < PAGE) break;
    if (from >= 100 * PAGE) throw new BranchStoreError("performance", "tooLarge");
  }
  return branchPerformance(cards, branchIds, now);
}

/** Per-branch staff, supervisors, delays and completion, read together (see `branch_directory_stats`). */
type DirectoryStats = Readonly<{
  staff: StaffByBranch;
  performance: Map<string, BranchPerformance>;
  delayed: Map<string, number>;
  vehicleSupervisors: { branch_id: string; supervisor_id: string }[];
}>;

type DirectoryStatsRow = {
  branch_id: string; workers: number; supervisor_accounts: string[]; vehicle_supervisors: string[]; delayed_vehicles: number;
  daily_handled: number[] | null; daily_completed: number[] | null; previous_handled: number | null; previous_completed: number | null;
};

/**
 * The directory's per-branch figures as database totals (2026-12-17, migration 20261217100000):
 * one request and one row per branch instead of every Worker/Supervisor account, the cards of the
 * last 60 days, every supervised vehicle and every open delay. Same figures as the per-part reads
 * below (verified against them); null when the function cannot be used, and the caller reads the
 * parts as before. Caller authorized `branches:manage`.
 */
async function directoryStats(now: number): Promise<DirectoryStats | null> {
  const { data, error } = await createSupabaseAdminClient().rpc("branch_directory_stats", {
    p_now: new Date(now).toISOString(), p_window_days: COMPLETION_WINDOW_DAYS, p_trend_days: COMPLETION_TREND_DAYS,
  });
  if (error) {
    // A missing function (not applied yet) is expected during a deploy; anything else is reported.
    if (!MISSING_SCHEMA_CODES.has(error.code ?? "")) reportDirectoryError("stats", new BranchStoreError("stats", error.code));
    return null;
  }
  const rows = (data ?? []) as DirectoryStatsRow[];
  const workers = new Map<string, number>();
  const supervisors = new Map<string, string[]>();
  const performance = new Map<string, BranchPerformance>();
  const delayed = new Map<string, number>();
  const vehicleSupervisors: { branch_id: string; supervisor_id: string }[] = [];
  for (const row of rows) {
    if (row.workers > 0) workers.set(row.branch_id, row.workers);
    if (row.supervisor_accounts.length > 0) supervisors.set(row.branch_id, row.supervisor_accounts);
    if (row.delayed_vehicles > 0) delayed.set(row.branch_id, row.delayed_vehicles);
    for (const id of row.vehicle_supervisors) vehicleSupervisors.push({ branch_id: row.branch_id, supervisor_id: id });
    const handled = row.daily_handled ?? [];
    performance.set(row.branch_id, performanceFromCounts({
      daily: handled.map((count, index) => ({ handled: count, completed: row.daily_completed?.[index] ?? 0 })),
      previous: { handled: row.previous_handled ?? 0, completed: row.previous_completed ?? 0 },
    }, now));
  }
  return { staff: { workers, supervisors }, performance, delayed, vehicleSupervisors };
}

async function fetchDirectory(client: SupabaseClient, now: number = Date.now()): Promise<BranchDirectoryData> {
  const [branches, summary, supervisors, centers, stats] = await Promise.all([
    client
      .from("branches")
      .select("id,name,region,status,supervisor_id,maintenance_center_id,updated_at,maintenance_center:maintenance_centers!branches_maintenance_center_id_fkey(name)")
      .order("created_at", { ascending: true })
      .order("name", { ascending: true })
      .limit(1000),
    client
      .from("branch_operational_summary")
      .select("branch_id,vehicles,operational_vehicles,in_maintenance_vehicles,open_cards,estimated_cost_sar,paid_sar")
      .limit(1000),
    fetchSupervisorOptions(client),
    fetchMaintenanceCenters(client),
    directoryStats(now).catch((error: unknown) => { reportDirectoryError("stats", error); return null; }),
  ]);
  if (branches.error) throw new BranchStoreError("list", branches.error.code);
  if (summary.error) throw new BranchStoreError("summary", summary.error.code);

  const summaryById = new Map(((summary.data ?? []) as SummaryRow[]).map((row) => [row.branch_id, row]));
  const branchRows = (branches.data ?? []) as unknown as BranchRow[];
  // Without the database totals, each part is read as before: staff, completion and delays fail on
  // their own, and the directory still shows with dashes for them.
  const [staff, performance, delayed, vehicleSupervisors] = stats
    ? [stats.staff, stats.performance, stats.delayed, { data: stats.vehicleSupervisors, error: null }]
    : await Promise.all([
      staffByBranch(now).catch((error: unknown) => { reportDirectoryError("workers", error); return null; }),
      performanceOf(branchRows.map((row) => row.id), now).catch((error: unknown) => { reportDirectoryError("performance", error); return null; }),
      delayedVehicleCounts().catch((error: unknown) => { reportDirectoryError("delays", error); return null; }),
      readAll((from, to) => client.from("vehicles").select("branch_id,supervisor_id").not("supervisor_id", "is", null).order("id").range(from, to)),
    ]);
  const supervisorById = new Map(supervisors.map((option) => [option.id, option.label]));
  const workers = staff?.workers ?? null;
  // Without an assigned supervisor, the list shows those the branch page's team shows (vehicles, then accounts).
  if (vehicleSupervisors.error) reportDirectoryError("vehicle-supervisors", vehicleSupervisors.error);
  const vehicleRows = (vehicleSupervisors.error ? [] : vehicleSupervisors.data ?? []) as { branch_id: string; supervisor_id: string }[];
  // One supervisor per branch (user rule 2026-12-13): a supervisor assigned to a branch is not shown on another one.
  const assignedSupervisors = new Set(branchRows.map((row) => row.supervisor_id).filter((id): id is string => id !== null));
  const fallbackSupervisors = (branchId: string) => [
    ...vehicleRows.filter((vehicle) => vehicle.branch_id === branchId).map((vehicle) => vehicle.supervisor_id),
    ...(staff?.supervisors.get(branchId) ?? []),
  ].filter((id) => !assignedSupervisors.has(id));

  const rows = branchRows.flatMap((row): BranchDirectoryRow[] => {
    if (!isBranchRegion(row.region) || !isBranchStatus(row.status)) return [];
    const totals = summaryById.get(row.id);
    const result = performance?.get(row.id);
    const totalCost = toNumber(totals?.estimated_cost_sar ?? null);
    const paid = toNumber(totals?.paid_sar ?? null);
    return [{
      id: row.id,
      name: row.name,
      region: row.region,
      status: row.status,
      supervisorId: row.supervisor_id,
      supervisor: shownSupervisors(row.supervisor_id, fallbackSupervisors(row.id), supervisorById).map((id) => supervisorById.get(id)).join(" · ") || "—",
      maintenanceCenterId: row.maintenance_center_id,
      workshop: row.maintenance_center?.name ?? "—",
      workers: workers ? workers.get(row.id) ?? 0 : null,
      vehicles: totals?.vehicles ?? 0,
      operationalVehicles: totals?.operational_vehicles ?? null,
      inMaintenanceVehicles: totals?.in_maintenance_vehicles ?? null,
      delayedVehicles: delayed ? delayed.get(row.id) ?? 0 : null,
      openCards: totals?.open_cards ?? 0,
      completion: result?.rate ?? null,
      completionPrevious: result?.previousRate ?? null,
      completionChange: result?.change ?? null,
      completionDaily: result?.daily ?? null,
      totalCost,
      paid,
      remaining: totalCost !== null && paid !== null ? totalCost - paid : null,
      updatedAt: row.updated_at,
    }];
  });

  return { rows, supervisors: supervisors.filter((option) => option.assignable), centers };
}

/** The Admin branch directory. Authorizes `branches:manage` itself, whatever the page checked. */
export async function loadBranchDirectory(): Promise<{ ok: true; data: BranchDirectoryData } | { ok: false; reason: BranchLoadFailure }> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  try {
    return { ok: true, data: await fetchDirectory(await createSupabaseServerClient()) };
  } catch (error) {
    reportBranchError("directory", error);
    return { ok: false, reason: failureReason(error) };
  }
}

/**
 * Active branches (id, name) for any signed-in account with an approved role. A Car Wash account
 * is offered (and, through the profile action, limited to) the Sakaka branches only (2026-12-19).
 */
export async function loadBranchOptions(): Promise<{ ok: true; options: BranchOption[] } | { ok: false; reason: BranchLoadFailure }> {
  const auth = await authorize();
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("branch_options");
    if (error) throw new BranchStoreError("options", error.code);
    const options = (data ?? []) as BranchOption[];
    return { ok: true, options: auth.user.role === "carwash" ? options.filter((option) => isSakakaBranchName(option.name)) : options };
  } catch (error) {
    reportBranchError("options", error);
    return { ok: false, reason: failureReason(error) };
  }
}
