import "server-only";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  buildBranchDailyReport,
  normalizeRange,
  riyadhDayStart,
  riyadhDateKey,
  type BranchDailyReport,
  type ReportBranch,
  type ReportCard,
  type ReportRange,
  type ReportTask,
  type ReportTrip,
  type ReportVehicle,
} from "./model";

/**
 * Branch daily report data. The tables are server-only (RLS on, no policies),
 * so this module reads them with the service role, but only after the caller
 * passes `reports:view`. Money columns are not even selected unless the caller
 * also holds `reports:financial`, so they cannot leak to the page.
 */

export type ReportLoadFailure = "forbidden" | "notConfigured" | "tooLarge" | "unavailable";

export type ReportRequest = Readonly<{ from?: unknown; to?: unknown; branch?: unknown; defaultToToday?: boolean }>;

export type ReportData = Readonly<{
  report: BranchDailyReport;
  /** All branches, for the branch filter. */
  branches: ReportBranch[];
  /** The branch filter in effect (null = all branches). */
  branchId: string | null;
  includeFinancial: boolean;
  /** The requested range was changed to fit the rules (future end, too long, reversed). */
  rangeAdjusted: boolean;
}>;

export type ReportResult = { ok: true; data: ReportData } | { ok: false; reason: ReportLoadFailure };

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

type CardRow = { id: string; vehicle_id: string; branch_id: string; opened_at: string; closed_at: string | null; due_at: string | null; estimated_cost_sar?: number | string | null; paid_sar?: number | string };
type TripRow = { id: string; driver_id: string; vehicle_id: string | null; branch_id: string | null; started_at: string | null; ended_at: string | null };
type TaskRow = { id: string; completed_at: string; card: { branch_id: string } | { branch_id: string }[] | null };

const time = (value: string | null) => (value === null ? null : Date.parse(value));
const amount = (value: number | string | null) => (value === null ? null : Number(value));

export async function loadBranchDailyReport(request: ReportRequest, locale: string, now = Date.now()): Promise<ReportResult> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  const includeFinancial = hasPermission(auth.user.role, "reports:financial");

  const today = riyadhDateKey(now);
  const normalized = normalizeRange({
    ...request,
    from: request.from || (request.defaultToToday ? today : undefined),
    to: request.to || (request.defaultToToday ? today : undefined),
  }, now);
  const range: ReportRange = { from: normalized.from, to: normalized.to };
  const start = new Date(riyadhDayStart(range.from)!).toISOString();
  const end = new Date(riyadhDayStart(range.to)! + 24 * 60 * 60 * 1000).toISOString();

  try {
    const client = createSupabaseAdminClient();
    const cardColumns = `id,vehicle_id,branch_id,opened_at,closed_at,due_at${includeFinancial ? ",estimated_cost_sar,paid_sar" : ""}`;
    const select = (table: string, columns: string) => client.from(table).select(columns, { count: "exact" });
    const [branchRows, vehicleRows, cardRows, tripRows, taskRows] = await Promise.all([
      fetchAll<{ id: string; name: string }>("branches", (from, to) => select("branches", "id,name").order("id").range(from, to)),
      fetchAll<{ id: string; branch_id: string; created_at: string }>("vehicles", (from, to) =>
        select("vehicles", "id,branch_id,created_at").lt("created_at", end).order("id").range(from, to)),
      // Cards that were open at some point in the range.
      fetchAll<CardRow>("maintenance_cards", (from, to) =>
        select("maintenance_cards", cardColumns).lt("opened_at", end).or(`closed_at.is.null,closed_at.gte.${start}`).order("id").range(from, to)),
      // Trips in progress at some point in the range.
      fetchAll<TripRow>("trips", (from, to) =>
        select("trips", "id,driver_id,vehicle_id,branch_id,started_at,ended_at").lt("started_at", end).or(`ended_at.is.null,ended_at.gte.${start}`).order("id").range(from, to)),
      fetchAll<TaskRow>("maintenance_tasks", (from, to) =>
        select("maintenance_tasks", "id,completed_at,card:maintenance_cards!inner(branch_id)").gte("completed_at", start).lt("completed_at", end).order("id").range(from, to)),
    ]);

    const collator = new Intl.Collator(locale);
    const allBranches = branchRows.map((row) => ({ id: row.id, name: row.name })).sort((a, b) => collator.compare(a.name, b.name));
    const requestedBranch = typeof request.branch === "string" && UUID.test(request.branch) ? request.branch : null;
    const branchId = requestedBranch && allBranches.some((branch) => branch.id === requestedBranch) ? requestedBranch : null;

    const vehicles: ReportVehicle[] = vehicleRows.map((row) => ({ id: row.id, branchId: row.branch_id, createdAt: Date.parse(row.created_at) }));

    const cards: ReportCard[] = cardRows.map((row) => ({
      id: row.id,
      vehicleId: row.vehicle_id,
      branchId: row.branch_id,
      openedAt: Date.parse(row.opened_at),
      closedAt: time(row.closed_at),
      dueAt: time(row.due_at),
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
      return card ? [{ branchId: card.branch_id, completedAt: Date.parse(row.completed_at) }] : [];
    });

    const report = buildBranchDailyReport({
      range,
      now,
      branches: branchId ? allBranches.filter((branch) => branch.id === branchId) : allBranches,
      vehicles,
      cards,
      trips,
      tasks,
      includeFinancial,
    });

    return { ok: true, data: { report, branches: allBranches, branchId, includeFinancial, rangeAdjusted: normalized.adjusted } };
  } catch (error) {
    reportError(error);
    if (error instanceof ReportTooLargeError) return { ok: false, reason: "tooLarge" };
    if (error instanceof ReportStoreError && error.code !== undefined && MISSING_SCHEMA_CODES.has(error.code)) return { ok: false, reason: "notConfigured" };
    return { ok: false, reason: "unavailable" };
  }
}
