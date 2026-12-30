import "server-only";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ExcellenceStoreError, listRoleAccounts } from "@/features/excellence/server";
import {
  buildBranchDailyReport,
  buildEmployeeMonthRows,
  currentMonthKey,
  isEmployeeRole,
  monthRange,
  parseMonthKey,
  selectableMonths,
  riyadhDayStart,
  summarizeBranchMonth,
  type BranchDailyReport,
  type BranchMonthSummary,
  type EmployeeMonthRow,
  type ReportAssignedTask,
  type ReportBranch,
  type ReportCard,
  type ReportEmployee,
  type ReportRange,
  type ReportTask,
  type ReportTrip,
  type ReportVehicle,
  type ReportWorkerTask,
} from "./model";

/**
 * Monthly report data. The tables are server-only (RLS on, no policies), so
 * this module reads them with the service role, but only after the caller
 * passes `reports:view`. Money columns are not even selected unless the caller
 * also holds `reports:financial`, so they cannot leak to the page.
 */

export type ReportPeriod = Readonly<{ now: number; month: string; currentMonth: string; months: string[]; range: ReportRange }>;

/** The requested month (or the current one), resolved against the current time in Riyadh. */
export function resolveReportPeriod(requestedMonth: unknown, now = Date.now()): ReportPeriod {
  const month = parseMonthKey(requestedMonth, now);
  return { now, month, currentMonth: currentMonthKey(now), months: selectableMonths(now), range: monthRange(month, now) };
}

export type ReportLoadFailure = "forbidden" | "notConfigured" | "tooLarge" | "unavailable";

export type MonthReportData = Readonly<{
  /** Day-by-day rows for the listed branches (Overview details and downloads). */
  report: BranchDailyReport;
  /** Every listed branch for the month (Branches tab). */
  branchSummary: BranchMonthSummary;
  /** Employees of the listed branches (all employees when no branch filter). */
  employees: EmployeeMonthRow[];
  /** All branches, for the branch filter. */
  branches: ReportBranch[];
  /** The branch filter in effect (null = all branches). */
  branchId: string | null;
  /** Maintenance supervisor's name per branch id (missing when the branch has none). */
  supervisors: Readonly<Record<string, string>>;
  includeFinancial: boolean;
}>;

export type MonthReportResult = { ok: true; data: MonthReportData } | { ok: false; reason: ReportLoadFailure };

/** Upper bound per table; a larger result asks the user to narrow the range instead of reporting partial counts. */
const ROW_LIMIT = 20000;
const MISSING_SCHEMA_CODES = new Set(["PGRST205", "PGRST202", "PGRST200", "42P01", "42703", "42883"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ReportStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`reports ${operation} failed (${code ?? "unknown"})`);
    this.name = "ReportStoreError";
    this.code = code;
  }
}

class ReportTooLargeError extends Error {
  constructor(table: string) {
    super(`reports ${table} exceeded ${ROW_LIMIT} rows`);
    this.name = "ReportTooLargeError";
  }
}

function reportError(error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: "reports:load",
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Page = { data: unknown[] | null; error: { code?: string } | null; count: number | null };
/** A fresh filtered query for one page; `range` is applied by fetchAll. */
type PageQuery = (from: number, to: number) => PromiseLike<Page>;

/** Rows per request: at or below Supabase's default API max-rows (1000). */
const PAGE_SIZE = 1000;

/**
 * Reads every matching row. Pages are ordered by id and fetched until the
 * exact count is reached, so a server-side max-rows cap can never silently
 * truncate the data (and the counts calculated from it).
 */
async function fetchAll<T>(table: string, query: PageQuery): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const page = await query(rows.length, rows.length + PAGE_SIZE - 1);
    if (page.error) throw new ReportStoreError(table, page.error.code);
    const total = page.count ?? 0;
    if (total > ROW_LIMIT) throw new ReportTooLargeError(table);
    const data = (page.data ?? []) as T[];
    rows.push(...data);
    if (rows.length >= total || data.length === 0) {
      if (rows.length < total) throw new ReportStoreError(table, "incomplete");
      return rows;
    }
  }
}

type CardRow = { id: string; vehicle_id: string; branch_id: string; opened_at: string; closed_at: string | null; due_at: string | null; opened_by: string | null; closed_by: string | null; estimated_cost_sar?: number | string | null; paid_sar?: number | string };
type TripRow = { id: string; driver_id: string; vehicle_id: string | null; branch_id: string | null; started_at: string | null; ended_at: string | null };
type TaskRow = { id: string; completed_at: string; completed_by: string | null; card: { branch_id: string } | { branch_id: string }[] | null };
type WorkRow = { worker_id: string; status: ReportWorkerTask["status"]; rating: number | string | null };
type AssignedRow = { branch_id: string; completed_by: string | null; completed_at: string };


const time = (value: string | null) => (value === null ? null : Date.parse(value));
const amount = (value: number | string | null) => (value === null ? null : Number(value));

/**
 * Everything the monthly Reports page shows for one range (a month), for all
 * branches or one. Employees are placed in their server-held branch.
 */
export async function loadMonthReport(request: Readonly<{ range: ReportRange; branch?: unknown }>, locale: string, now = Date.now()): Promise<MonthReportResult> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  const includeFinancial = hasPermission(auth.user.role, "reports:financial");
  const { range } = request;
  const start = new Date(riyadhDayStart(range.from)!).toISOString();
  const end = new Date(riyadhDayStart(range.to)! + 24 * 60 * 60 * 1000).toISOString();

  try {
    const client = createSupabaseAdminClient();
    const cardColumns = `id,vehicle_id,branch_id,opened_at,closed_at,due_at,opened_by,closed_by${includeFinancial ? ",estimated_cost_sar,paid_sar" : ""}`;
    const select = (table: string, columns: string) => client.from(table).select(columns, { count: "exact" });
    const [branchRows, vehicleRows, cardRows, tripRows, taskRows, workRows, assignedRows, accounts] = await Promise.all([
      fetchAll<{ id: string; name: string; supervisor_id: string | null }>("branches", (from, to) => select("branches", "id,name,supervisor_id").order("id").range(from, to)),
      fetchAll<{ id: string; branch_id: string; created_at: string }>("vehicles", (from, to) =>
        select("vehicles", "id,branch_id,created_at").lt("created_at", end).order("id").range(from, to)),
      // Cards that were open at some point in the range.
      fetchAll<CardRow>("maintenance_cards", (from, to) =>
        select("maintenance_cards", cardColumns).eq("is_test", false).lt("opened_at", end).or(`closed_at.is.null,closed_at.gte.${start}`).order("id").range(from, to)),
      // Trips in progress at some point in the range.
      fetchAll<TripRow>("trips", (from, to) =>
        select("trips", "id,driver_id,vehicle_id,branch_id,started_at,ended_at").lt("started_at", end).or(`ended_at.is.null,ended_at.gte.${start}`).order("id").range(from, to)),
      fetchAll<TaskRow>("maintenance_tasks", (from, to) =>
        select("maintenance_tasks", "id,completed_at,completed_by,card:maintenance_cards!inner(branch_id)").eq("card.is_test", false).gte("completed_at", start).lt("completed_at", end).order("id").range(from, to)),
      // Worker tasks finished in the range.
      fetchAll<WorkRow>("worker_work_reports", (from, to) =>
        select("worker_work_reports", "id,worker_id,status,rating").in("status", ["pending", "approved", "rejected", "recorded"]).gte("completed_at", start).lt("completed_at", end).order("id").range(from, to)),
      // Assigned tasks completed in the range, without those the system closed when their time ran out.
      fetchAll<AssignedRow>("assigned_tasks", (from, to) =>
        select("assigned_tasks", "id,branch_id,completed_by,completed_at").eq("status", "completed").is("close_reason", null).gte("completed_at", start).lt("completed_at", end).order("id").range(from, to)),
      listRoleAccounts(),
    ]);

    const collator = new Intl.Collator(locale);
    const allBranches = branchRows.map((row) => ({ id: row.id, name: row.name })).sort((a, b) => collator.compare(a.name, b.name));
    const requestedBranch = typeof request.branch === "string" && UUID.test(request.branch) ? request.branch.toLowerCase() : null;
    const branchId = requestedBranch && allBranches.some((branch) => branch.id === requestedBranch) ? requestedBranch : null;
    const listedBranches = branchId ? allBranches.filter((branch) => branch.id === branchId) : allBranches;

    const vehicles: ReportVehicle[] = vehicleRows.map((row) => ({ id: row.id, branchId: row.branch_id, createdAt: Date.parse(row.created_at) }));
    const cards: ReportCard[] = cardRows.map((row) => ({
      id: row.id,
      vehicleId: row.vehicle_id,
      branchId: row.branch_id,
      openedAt: Date.parse(row.opened_at),
      closedAt: time(row.closed_at),
      dueAt: time(row.due_at),
      openedBy: row.opened_by,
      closedBy: row.closed_by,
      ...(includeFinancial ? { estimatedCostSar: amount(row.estimated_cost_sar ?? null), paidSar: amount(row.paid_sar ?? 0) ?? 0 } : {}),
    }));
    const trips: ReportTrip[] = tripRows.map((row) => ({
      id: row.id,
      driverId: row.driver_id,
      vehicleId: row.vehicle_id,
      branchId: row.branch_id,
      startedAt: time(row.started_at),
      endedAt: time(row.ended_at),
    }));
    const tasks: ReportTask[] = taskRows.flatMap((row) => {
      const card = Array.isArray(row.card) ? row.card[0] : row.card;
      return card ? [{ branchId: card.branch_id, completedAt: Date.parse(row.completed_at), completedBy: row.completed_by }] : [];
    });
    const workerTasks: ReportWorkerTask[] = workRows.map((row) => ({ workerId: row.worker_id, status: row.status, rating: row.rating === null ? null : Number(row.rating) }));
    const assigned: ReportAssignedTask[] = assignedRows.map((row) => ({ branchId: row.branch_id, completedBy: row.completed_by, completedAt: Date.parse(row.completed_at) }));
    const staff: ReportEmployee[] = accounts.flatMap((account) => (isEmployeeRole(account.role) && (!branchId || account.branchId === branchId))
      ? [{ id: account.id, name: account.name, role: account.role, branchId: account.branchId }]
      : []);

    const report = buildBranchDailyReport({ range, now, branches: listedBranches, vehicles, cards, trips, tasks, includeFinancial });
    const employees = buildEmployeeMonthRows({ range, now, locale, employees: staff, branches: allBranches, trips, cards, tasks, workerTasks, assigned });
    const branchSummary = summarizeBranchMonth({ report, includeFinancial, employees, assigned });
    const nameById = new Map(accounts.map((account) => [account.id, account.name]));
    const supervisors: Record<string, string> = {};
    for (const row of branchRows) {
      const name = row.supervisor_id ? nameById.get(row.supervisor_id) : undefined;
      if (name) supervisors[row.id] = name;
    }

    return { ok: true, data: { report, branchSummary, employees, branches: allBranches, branchId, supervisors, includeFinancial } };
  } catch (error) {
    reportError(error);
    if (error instanceof ReportTooLargeError) return { ok: false, reason: "tooLarge" };
    const code = error instanceof ReportStoreError || error instanceof ExcellenceStoreError ? error.code : undefined;
    if (code !== undefined && MISSING_SCHEMA_CODES.has(code)) return { ok: false, reason: "notConfigured" };
    return { ok: false, reason: "unavailable" };
  }
}

// ── Download history (التقارير السابقة) ──────────────────────────────────────

export type ReportDownloadEntry = Readonly<{
  id: string;
  tab: "overview" | "employees";
  month: string;
  branchName: string | null;
  employeeRole: string | null;
  title: string;
  includesFinancial: boolean;
  createdAt: number;
}>;

export type ReportDownloadRecord = Readonly<{
  tab: "overview" | "employees";
  month: string;
  branchId: string | null;
  branchName: string | null;
  employeeRole: string | null;
  title: string;
  includesFinancial: boolean;
  /** The printed report (an ExportDocument), stored as it was. */
  document: unknown;
}>;

/** History entries shown on the page; the stored reports are not loaded here. */
const HISTORY_LIMIT = 30;

export type ReportHistoryResult = { ok: true; entries: ReportDownloadEntry[] } | { ok: false; reason: "forbidden" | "notConfigured" | "unavailable" };

function historyFailure(error: { code?: string } | null): "notConfigured" | "unavailable" {
  return error?.code !== undefined && MISSING_SCHEMA_CODES.has(error.code) ? "notConfigured" : "unavailable";
}

/** The caller's most recent downloads, newest first. */
export async function loadReportHistory(): Promise<ReportHistoryResult> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  const { data, error } = await createSupabaseAdminClient()
    .from("report_downloads")
    .select("id,tab,month,branch_name,employee_role,title,includes_financial,created_at")
    .eq("user_id", auth.user.id)
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (error) {
    reportError(new ReportStoreError("history", error.code));
    return { ok: false, reason: historyFailure(error) };
  }
  type Row = { id: string; tab: "overview" | "employees"; month: string; branch_name: string | null; employee_role: string | null; title: string; includes_financial: boolean; created_at: string };
  return {
    ok: true,
    entries: ((data ?? []) as Row[]).map((row) => ({
      id: row.id,
      tab: row.tab,
      month: row.month,
      branchName: row.branch_name,
      employeeRole: row.employee_role,
      title: row.title,
      includesFinancial: row.includes_financial,
      createdAt: Date.parse(row.created_at),
    })),
  };
}

/** Records a download for `userId`. Returns false when it could not be saved (the download still goes ahead). */
export async function recordReportDownload(userId: string, record: ReportDownloadRecord): Promise<boolean> {
  const { error } = await createSupabaseAdminClient().from("report_downloads").insert({
    user_id: userId,
    tab: record.tab,
    month: record.month,
    branch_id: record.branchId,
    branch_name: record.branchName,
    employee_role: record.employeeRole,
    title: record.title,
    includes_financial: record.includesFinancial,
    document: record.document,
  });
  if (error) reportError(new ReportStoreError("record download", error.code));
  return !error;
}

/** One of `userId`'s stored reports, or null when it is not theirs or does not exist. */
export async function readReportDownload(userId: string, id: string): Promise<unknown | null> {
  if (!UUID.test(id)) return null;
  const { data, error } = await createSupabaseAdminClient()
    .from("report_downloads")
    .select("document")
    .eq("id", id.toLowerCase())
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    reportError(new ReportStoreError("read download", error.code));
    throw new ReportStoreError("read download", error.code);
  }
  return (data as { document: unknown } | null)?.document ?? null;
}

/** Deletes one of `userId`'s stored reports for good. One that is already gone, or is not theirs, deletes nothing. */
export async function deleteReportDownload(userId: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const { error } = await createSupabaseAdminClient().from("report_downloads").delete().eq("id", id.toLowerCase()).eq("user_id", userId);
  if (error) reportError(new ReportStoreError("delete download", error.code));
  return !error;
}
