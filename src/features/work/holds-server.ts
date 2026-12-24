import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inChunks } from "@/lib/supabase/in-chunks";
import { displayNames } from "@/features/tracking/server";
import { detectVoiceType, VOICE_MAX_BYTES } from "./model";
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

/** Recordings added to a reason (migration 20261224120000), served through short-lived signed URLs. */
const VOICE_BUCKET = "worker-work-voice";
const SIGNED_URL_SECONDS = 300;

type Client = ReturnType<typeof createSupabaseAdminClient>;
type HoldRow = { report_id: string | null; assigned_task_id: string | null; reason: string; voice_path?: string | null; decided_by: string | null; needs_approval: boolean; status: HoldStatus; requested_at: string; started_at: string | null; ends_at: string | null; ended_at: string | null; open_ended: boolean; priority_task_id: string | null; priority_report: { status: string } | null; priority_task: { status: string } | null };

const HOLD_COLUMNS = "report_id,assigned_task_id,reason,voice_path,decided_by,needs_approval,status,requested_at,started_at,ends_at,ended_at,open_ended,priority_task_id,priority_report:worker_work_reports!work_task_holds_priority_report_id_fkey(status),priority_task:assigned_tasks!work_task_holds_priority_task_id_fkey(status)";

/** Whether the task a pause made room for is still open; null when there is none. */
function priorityOf(row: HoldRow): Hold["priority"] {
  if (row.priority_report) return row.priority_report.status === "in_progress" ? "open" : "done";
  return row.priority_task ? (row.priority_task.status === "completed" ? "done" : "open") : null;
}

/** Runs a query on the holds; before migration 20261224120000 (no recordings yet) again without `voice_path`. */
async function readHolds<T extends { error: { code?: string } | null }>(columns: string, query: (columns: string) => PromiseLike<T>): Promise<T> {
  const result = await query(columns);
  return result.error?.code === "42703" ? query(columns.replace("voice_path,", "")) : result;
}

/** Signed addresses of these recordings, by path; one that cannot be signed is left out (the reason is still shown). */
async function voiceUrls(client: Client, paths: readonly (string | null | undefined)[]): Promise<Map<string, string>> {
  const known = paths.filter((path): path is string => Boolean(path));
  if (known.length === 0) return new Map();
  const { data } = await client.storage.from(VOICE_BUCKET).createSignedUrls(known, SIGNED_URL_SECONDS);
  return new Map((data ?? []).flatMap((entry) => entry.path && entry.signedUrl ? [[entry.path, entry.signedUrl] as const] : []));
}

/** Every hold of these tasks, by task: Workers' own tasks (`report_id`), or assigned tasks (`assigned_task_id`, 2026-12-22). */
export async function loadHolds(client: Client, ids: readonly string[], column: "report_id" | "assigned_task_id" = "report_id"): Promise<Map<string, Hold[]>> {
  const { data, error } = await readHolds(HOLD_COLUMNS, (columns) => inChunks(ids, (chunk) => client.from("work_task_holds")
    .select(columns).in(column, chunk).order("requested_at").limit(1000)));
  if (error) throw new HoldStoreError("load", error.code);
  const rows = (data ?? []) as unknown as HoldRow[];
  const deciders = [...new Set(rows.map((row) => row.decided_by).filter((id): id is string => id !== null))];
  const [names, voices] = await Promise.all([
    deciders.length > 0 ? displayNames(client, deciders) : null,
    voiceUrls(client, rows.map((row) => row.voice_path)),
  ]);
  const holds = new Map<string, Hold[]>();
  for (const row of rows) {
    const hold: Hold = { reason: row.reason, voiceUrl: row.voice_path ? voices.get(row.voice_path) ?? null : null, decidedBy: row.decided_by ? names?.get(row.decided_by)?.name ?? "—" : null, needsApproval: row.needs_approval, status: row.status, requestedAt: row.requested_at, startedAt: row.started_at, endsAt: row.ends_at, endedAt: row.ended_at, openEnded: row.open_ended, byAdmin: row.priority_task_id !== null && !row.needs_approval, priority: priorityOf(row) };
    const key = row[column];
    if (key) holds.set(key, [...(holds.get(key) ?? []), hold]);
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

/**
 * As `addHold` (own task) or `holdAssignment` (assigned task), with a recording added to the reason. The file is stored
 * first and removed again when the hold is refused; the database applies the same rules in one transaction.
 */
export async function addHoldWithVoice(actorId: string, task: Readonly<{ kind: "work" | "assigned"; id: string }>, reason: string, openEnded: boolean, voice: Uint8Array): Promise<Change<{ outcome: "granted" | "requested" }>> {
  const type = voice.byteLength > 0 && voice.byteLength <= VOICE_MAX_BYTES ? detectVoiceType(voice) : null;
  if (!type) return { ok: false, error: "voice" };
  const client = createSupabaseAdminClient();
  const path = `${actorId}/holds/${randomUUID()}.${type.extension}`;
  const upload = await client.storage.from(VOICE_BUCKET).upload(path, voice, { contentType: type.contentType, upsert: false });
  if (upload.error) throw new HoldStoreError("voiceUpload", upload.error.name);
  const { data, error } = await client.rpc("work_hold_add_voice", {
    p_report: task.kind === "work" ? task.id : null, p_task: task.kind === "assigned" ? task.id : null, p_actor: actorId, p_reason: reason, p_open_ended: openEnded,
    p_voice_path: path, p_voice_content_type: type.contentType, p_voice_size: voice.byteLength,
  });
  if (error) {
    await client.storage.from(VOICE_BUCKET).remove([path]);
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new HoldStoreError("addVoice", error.code);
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
  const { data, error } = await readHolds("id,report_id,assigned_task_id,worker_id,reason,voice_path,open_ended,requested_at,report:worker_work_reports!work_task_holds_report_id_fkey(title,vehicle:vehicles(plate_number)),assigned:assigned_tasks!work_task_holds_assigned_task_id_fkey(description,vehicle:vehicles(plate_number))",
    (columns) => client.from("work_task_holds").select(columns).eq("status", "requested").neq("worker_id", viewerId).order("requested_at").limit(200));
  if (error) throw new HoldStoreError("requests", error.code);
  type Task = { title?: string | null; description?: string; vehicle: { plate_number: string } | null } | null;
  const rows = (data ?? []) as unknown as { id: string; report_id: string | null; assigned_task_id: string | null; worker_id: string; reason: string; voice_path?: string | null; open_ended: boolean; requested_at: string; report: Task; assigned: Task }[];
  if (rows.length === 0) return [];
  const ids = (key: "report_id" | "assigned_task_id") => rows.map((row) => row[key]).filter((id): id is string => id !== null);
  const [people, holds, assignedHolds, voices] = await Promise.all([
    displayNames(client, [...new Set(rows.map((row) => row.worker_id))]),
    loadHolds(client, ids("report_id")),
    // Requests on assigned tasks (2026-12-22) are decided here too.
    ids("assigned_task_id").length > 0 ? loadHolds(client, ids("assigned_task_id"), "assigned_task_id") : Promise.resolve(new Map<string, Hold[]>()),
    voiceUrls(client, rows.map((row) => row.voice_path)),
  ]);
  return rows.map((row) => {
    const used = summarizeHolds((row.assigned_task_id ? assignedHolds.get(row.assigned_task_id) : holds.get(row.report_id ?? "")) ?? [], now);
    const task = row.assigned ?? row.report;
    return {
      id: row.id, worker: people.get(row.worker_id)?.name ?? "—", branch: people.get(row.worker_id)?.branch ?? null,
      task: (row.assigned ? row.assigned.description : row.report?.title) ?? null, vehicle: task?.vehicle?.plate_number ?? null, reason: row.reason, voiceUrl: row.voice_path ? voices.get(row.voice_path) ?? null : null, openEnded: row.open_ended, requestedAt: row.requested_at, count: used.count, minutes: used.minutes,
      assigned: row.assigned_task_id !== null,
    };
  });
}
