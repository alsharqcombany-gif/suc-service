import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { displayNames } from "@/features/tracking/server";
import type { TaskType, TaskTypeNames } from "@/features/work/model";
import { APPEAL_DAYS, appealErrorOf, isAppealRefusal, isAppealStatus, NO_APPEAL_RULES, type AppealDecision, type AppealError, type AppealRefusal, type AppealRules, type OpenAppeal, type ReportAppeal, type WorkerAppeals } from "./model";

/**
 * Appeals storage (migration 20261223110000). The tables are server-only; every change goes through the
 * database functions (granted to the service role only), which check the rules in one transaction.
 * Callers authorize `appeals:submit` (Worker) or `appeals:decide` (Admin) first.
 */

export class AppealStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`appeals ${operation} failed (${code ?? "unknown"})`);
    this.name = "AppealStoreError";
    this.code = code;
  }
}

export function reportAppealError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `appeals:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;
type Change = { ok: true } | { ok: false; error: AppealError };

/** The function or table is not there yet (migration not applied): appeals are simply off. */
function missing(code: string | undefined): boolean {
  return code === "PGRST202" || code === "42883" || code === "42P01" || code === "PGRST205";
}

function rulesOf(value: unknown): AppealRules {
  if (!value || typeof value !== "object") return NO_APPEAL_RULES;
  const row = value as { points_below?: unknown; stars_below?: unknown; days?: unknown };
  const number = (input: unknown) => (typeof input === "number" && Number.isInteger(input) ? input : null);
  return { pointsBelow: number(row.points_below), starsBelow: number(row.stars_below), days: number(row.days) ?? APPEAL_DAYS };
}

export async function loadAppealRules(client: Client = createSupabaseAdminClient()): Promise<AppealRules | null> {
  const { data, error } = await client.rpc("appeal_rules");
  if (error) {
    if (missing(error.code)) return null;
    throw new AppealStoreError("rules", error.code);
  }
  return rulesOf(data);
}

type AppealRow = { id: string; report_id: string; worker_id: string; status: string; reason: string; week_start: string; appealed_reviewed_at: string; decision_note: string | null; decided_at: string | null; rereviewed_at: string | null; created_at: string };
const APPEAL_COLUMNS = "id,report_id,worker_id,status,reason,week_start,appealed_reviewed_at,decision_note,decided_at,rereviewed_at,created_at";

function toAppeal(row: AppealRow): ReportAppeal | null {
  if (!isAppealStatus(row.status)) return null;
  return { id: row.id, reportId: row.report_id, workerId: row.worker_id, status: row.status, reason: row.reason, weekStart: row.week_start, appealedReviewedAt: row.appealed_reviewed_at, decisionNote: row.decision_note, decidedAt: row.decided_at, rereviewedAt: row.rereviewed_at, createdAt: row.created_at };
}

/** At most one appeal a week per Worker: this covers years of them. */
const WORKER_APPEALS_LIMIT = 200;

/**
 * The rules and every appeal on tasks the Worker is credited with (theirs and fellow Workers'), newest first:
 * two small reads. null when appeals are not available (migration missing).
 */
export async function loadWorkerAppeals(workerId: string): Promise<WorkerAppeals | null> {
  const client = createSupabaseAdminClient();
  const [rules, appeals] = await Promise.all([
    loadAppealRules(client),
    client.from("work_report_appeals").select(APPEAL_COLUMNS).contains("credited_ids", [workerId]).order("created_at", { ascending: false }).limit(WORKER_APPEALS_LIMIT),
  ]);
  if (appeals.error) {
    if (missing(appeals.error.code)) return null;
    throw new AppealStoreError("worker", appeals.error.code);
  }
  if (!rules) return null;
  return { rules, appeals: ((appeals.data ?? []) as AppealRow[]).map(toAppeal).filter((appeal): appeal is ReportAppeal => appeal !== null) };
}

/** Why the Worker may not appeal this task now ("ok": they may), from the database. */
export async function appealRefusalFor(workerId: string, reportId: string): Promise<AppealRefusal> {
  const { data, error } = await createSupabaseAdminClient().rpc("appeal_refusal", { p_report: reportId, p_worker: workerId });
  if (error) throw new AppealStoreError("refusal", error.code);
  return isAppealRefusal(data) ? data : "notFound";
}

type OpenRow = AppealRow & {
  credited_ids: string[]; appealed_status: "approved" | "rejected"; appealed_points: number | null; appealed_stars: number | null;
  report: { title: string | null; task_type: TaskType | null; task_type_names: TaskTypeNames | null; review_note: string | null; reviewed_by: string | null; completed_at: string | null; vehicle: { plate_number: string } | null } | null;
};

const OPEN_LIMIT = 200;

/** Appeals waiting for the Admin, oldest first. */
export async function listOpenAppeals(): Promise<OpenAppeal[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("work_report_appeals")
    .select(`${APPEAL_COLUMNS},credited_ids,appealed_status,appealed_points,appealed_stars,report:worker_work_reports(title,task_type,task_type_names,review_note,reviewed_by,completed_at,vehicle:vehicles(plate_number))`)
    .eq("status", "open").order("created_at").limit(OPEN_LIMIT);
  if (error) {
    if (missing(error.code)) return [];
    throw new AppealStoreError("open", error.code);
  }
  const rows = (data ?? []) as unknown as OpenRow[];
  if (rows.length === 0) return [];
  const people = await displayNames(client, [...new Set(rows.flatMap((row) => [row.worker_id, ...row.credited_ids, ...(row.report?.reviewed_by ? [row.report.reviewed_by] : [])]))]);
  return rows.map((row) => ({
    id: row.id, reportId: row.report_id,
    worker: people.get(row.worker_id)?.name ?? "—", branch: people.get(row.worker_id)?.branch ?? null,
    credited: row.credited_ids.map((id) => people.get(id)?.name ?? "—"),
    reason: row.reason, createdAt: row.created_at,
    appealedStatus: row.appealed_status, appealedPoints: row.appealed_points, appealedStars: row.appealed_stars, appealedReviewedAt: row.appealed_reviewed_at,
    reviewedBy: row.report?.reviewed_by ? people.get(row.report.reviewed_by)?.name ?? "—" : null,
    reviewNote: row.report?.review_note ?? null,
    taskTitle: row.report?.title ?? null, taskType: row.report?.task_type ?? null, taskTypeNames: row.report?.task_type_names ?? null,
    vehicle: row.report?.vehicle?.plate_number ?? null, completedAt: row.report?.completed_at ?? null,
  }));
}

/** A known refusal from the database, or a store error. */
function outcome(operation: string, error: { message?: string; code?: string } | null): Change {
  if (!error) return { ok: true };
  const known = appealErrorOf(error.message);
  if (known) return { ok: false, error: known };
  throw new AppealStoreError(operation, error.code);
}

export async function submitAppeal(workerId: string, reportId: string, reason: string): Promise<Change> {
  const { error } = await createSupabaseAdminClient().rpc("appeal_submit", { p_report: reportId, p_worker: workerId, p_reason: reason });
  return outcome("submit", error);
}

export async function withdrawAppeal(workerId: string, appealId: string): Promise<Change> {
  const { error } = await createSupabaseAdminClient().rpc("appeal_withdraw", { p_appeal: appealId, p_worker: workerId });
  return outcome("withdraw", error);
}

export async function decideAppeal(adminId: string, appealId: string, decision: AppealDecision): Promise<Change> {
  const modified = decision.action === "modify" ? decision : null;
  const approved = modified?.status === "approved" ? modified : null;
  const { error } = await createSupabaseAdminClient().rpc("appeal_decide", {
    p_appeal: appealId, p_admin: adminId, p_action: decision.action, p_note: decision.note,
    p_status: modified?.status ?? null,
    p_points: approved?.points ?? null,
    p_stars: approved?.stars ?? null,
  });
  return outcome("decide", error);
}

export async function setAppealThresholds(adminId: string, pointsBelow: number | null, starsBelow: number | null): Promise<Change> {
  const { error } = await createSupabaseAdminClient().rpc("appeal_settings_set", { p_admin: adminId, p_points_below: pointsBelow, p_stars_below: starsBelow });
  return outcome("settings", error);
}
