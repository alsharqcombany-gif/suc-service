import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inChunks } from "@/lib/supabase/in-chunks";
import { displayNames } from "@/features/tracking/server";
import { holdErrorOf, summarizeHolds, type Hold, type HoldError, type HoldRequest, type HoldStatus } from "./holds";

/**
 * Task holds storage (`work_task_holds`, migrations 20261220150000 and 20261220190000). The app only reads the table;
 * every change goes through the database functions, which enforce the rules in one transaction.
 * Callers authorize `work:submit` (own task) or `work:hold-decide`.
 */

export class HoldStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`holds ${operation} failed (${code ?? "unknown"})`);
    this.name = "HoldStoreError";
    this.code = code;
  }
}

export function reportHoldError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `holds:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;
type HoldRow = { report_id: string; reason: string; decided_by: string | null; needs_approval: boolean; status: HoldStatus; requested_at: string; started_at: string | null; ends_at: string | null; ended_at: string | null; open_ended: boolean; priority_task_id: string | null; priority_report: { status: string } | null; priority_task: { status: string } | null };

const HOLD_COLUMNS = "report_id,reason,decided_by,needs_approval,status,requested_at,started_at,ends_at,ended_at,open_ended,priority_task_id,priority_report:worker_work_reports!work_task_holds_priority_report_id_fkey(status),priority_task:assigned_tasks!work_task_holds_priority_task_id_fkey(status)";

/** Whether the task a pause made room for is still open; null when there is none. */
function priorityOf(row: HoldRow): Hold["priority"] {
  if (row.priority_report) return row.priority_report.status === "in_progress" ? "open" : "done";
  return row.priority_task ? (row.priority_task.status === "completed" ? "done" : "open") : null;
}

/** Every hold of these tasks, by task. */
export async function loadHolds(client: Client, reportIds: readonly string[]): Promise<Map<string, Hold[]>> {
  const { data, error } = await inChunks(reportIds, (chunk) => client.from("work_task_holds")
    .select(HOLD_COLUMNS).in("report_id", chunk).order("requested_at").limit(1000));
  if (error) throw new HoldStoreError("load", error.code);
  const rows = (data ?? []) as unknown as HoldRow[];
  const deciders = [...new Set(rows.map((row) => row.decided_by).filter((id): id is string => id !== null))];
  const names = deciders.length > 0 ? await displayNames(client, deciders) : null;
  const holds = new Map<string, Hold[]>();
  for (const row of rows) {
    const hold: Hold = { reason: row.reason, decidedBy: row.decided_by ? names?.get(row.decided_by)?.name ?? "—" : null, needsApproval: row.needs_approval, status: row.status, requestedAt: row.requested_at, startedAt: row.started_at, endsAt: row.ends_at, endedAt: row.ended_at, openEnded: row.open_ended, byAdmin: row.priority_task_id !== null && !row.needs_approval, priority: priorityOf(row) };
    holds.set(row.report_id, [...(holds.get(row.report_id) ?? []), hold]);
  }
  return holds;
}

type Change<T> = ({ ok: true } & T) | { ok: false; error: HoldError };

/** Pauses the caller's task for one of higher priority ("granted"), or asks for it ("requested"). */
export async function addHold(workerId: string, reportId: string, reason: string, openEnded: boolean): Promise<Change<{ outcome: "granted" | "requested" }>> {
  const { data, error } = await createSupabaseAdminClient().rpc("work_hold_add", { p_report: reportId, p_worker: workerId, p_reason: reason, p_open_ended: openEnded });
  if (error) {
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new HoldStoreError("add", error.code);
  }
  return { ok: true, outcome: data === "requested" ? "requested" : "granted" };
}

/** Ends the caller's running pause early, unless the higher-priority task is open; nothing to do when it already ended. */
export async function resumeHold(workerId: string, reportId: string): Promise<Change<object>> {
  const { error } = await createSupabaseAdminClient().rpc("work_hold_resume", { p_report: reportId, p_worker: workerId });
  if (error) {
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new HoldStoreError("resume", error.code);
  }
  return { ok: true };
}

export async function decideHold(actorId: string, holdId: string, approve: boolean): Promise<Change<object>> {
  const { error } = await createSupabaseAdminClient().rpc("work_hold_decide", { p_hold: holdId, p_actor: actorId, p_approve: approve });
  if (error) {
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new HoldStoreError("decide", error.code);
  }
  return { ok: true };
}

/** Requests awaiting a decision, oldest first, without the viewer's own. */
export async function listHoldRequests(viewerId: string, now: number = Date.now()): Promise<HoldRequest[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("work_task_holds")
    .select("id,report_id,worker_id,reason,open_ended,requested_at,report:worker_work_reports!work_task_holds_report_id_fkey(title,vehicle:vehicles(plate_number))")
    .eq("status", "requested").neq("worker_id", viewerId).order("requested_at").limit(200);
  if (error) throw new HoldStoreError("requests", error.code);
  const rows = (data ?? []) as unknown as { id: string; report_id: string; worker_id: string; reason: string; open_ended: boolean; requested_at: string; report: { title: string | null; vehicle: { plate_number: string } | null } | null }[];
  if (rows.length === 0) return [];
  const [people, holds] = await Promise.all([
    displayNames(client, [...new Set(rows.map((row) => row.worker_id))]),
    loadHolds(client, rows.map((row) => row.report_id)),
  ]);
  return rows.map((row) => {
    const used = summarizeHolds(holds.get(row.report_id) ?? [], now);
    return {
      id: row.id, worker: people.get(row.worker_id)?.name ?? "—", branch: people.get(row.worker_id)?.branch ?? null,
      task: row.report?.title ?? null, vehicle: row.report?.vehicle?.plate_number ?? null, reason: row.reason, openEnded: row.open_ended, requestedAt: row.requested_at, count: used.count, minutes: used.minutes,
    };
  });
}
