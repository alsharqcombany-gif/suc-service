import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { detectPhotoType, PHOTO_MAX_BYTES } from "@/features/photos/model";
import { displayNames } from "@/features/tracking/server";
import type { ReviewError, WorkDecision, WorkError, WorkerSummary, WorkInput, WorkReport, WorkStatus, Difficulty } from "./model";

/**
 * Worker work reports: server-only table `worker_work_reports` and private
 * bucket `worker-work-photos` (migration 20261207090000). Callers authorize
 * `work:submit` (own reports only) or `work:review` (all reports). Photos are
 * shown through short-lived signed URLs.
 */

const BUCKET = "worker-work-photos";
const SIGNED_URL_SECONDS = 300;

export class WorkStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`work ${operation} failed (${code ?? "unknown"})`);
    this.name = "WorkStoreError";
    this.code = code;
  }
}

export function reportWorkError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `work:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;

type ReportRow = {
  id: string;
  worker_id: string;
  title: string;
  difficulty: Difficulty;
  duration_minutes: number;
  completed_at: string;
  notes: string | null;
  photo_path: string;
  status: WorkStatus;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  vehicle: { plate_number: string } | null;
};

const REPORT_COLUMNS = "id,worker_id,title,difficulty,duration_minutes,completed_at,notes,photo_path,status,review_note,reviewed_by,reviewed_at,created_at,vehicle:vehicles(plate_number)";

async function toReports(client: Client, rows: readonly ReportRow[]): Promise<WorkReport[]> {
  if (rows.length === 0) return [];
  const [signed, names] = await Promise.all([
    client.storage.from(BUCKET).createSignedUrls(rows.map((row) => row.photo_path), SIGNED_URL_SECONDS),
    displayNames(client, [...new Set(rows.map((row) => row.reviewed_by).filter((id): id is string => id !== null))]),
  ]);
  const urls = new Map((signed.data ?? []).map((entry) => [entry.path, entry.signedUrl]));
  return rows.map((row) => ({
    id: row.id,
    workerId: row.worker_id,
    title: row.title,
    difficulty: row.difficulty,
    durationMinutes: row.duration_minutes,
    completedAt: row.completed_at,
    notes: row.notes,
    vehicle: row.vehicle?.plate_number ?? null,
    status: row.status,
    reviewNote: row.review_note,
    reviewedBy: row.reviewed_by ? names.get(row.reviewed_by)?.name ?? "—" : null,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    photoUrl: urls.get(row.photo_path) ?? null,
  }));
}

// ── Worker ──────────────────────────────────────────────────────────────────

export type VehicleChoice = Readonly<{ id: string; plate: string; branch: string | null }>;

/** Vehicles a Worker may link a job to (every vehicle; the link is optional). */
export async function listVehicleChoices(): Promise<VehicleChoice[]> {
  const { data, error } = await createSupabaseAdminClient().from("vehicles").select("id,plate_number,branch:branches(name)").order("plate_number").limit(2000);
  if (error) throw new WorkStoreError("vehicles", error.code);
  return ((data ?? []) as unknown as { id: string; plate_number: string; branch: { name: string } | null }[])
    .map((row) => ({ id: row.id, plate: row.plate_number, branch: row.branch?.name ?? null }));
}

/** The Worker's own reports, newest first. */
export async function listOwnReports(workerId: string, limit = 50): Promise<WorkReport[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw new WorkStoreError("own", error.code);
  return toReports(client, (data ?? []) as unknown as ReportRow[]);
}

/** Stores the photo, then the report; removes the photo again if the report cannot be stored. */
export async function submitReport(workerId: string, input: WorkInput, bytes: Uint8Array): Promise<{ ok: true; id: string } | { ok: false; error: WorkError }> {
  if (bytes.byteLength === 0) return { ok: false, error: "invalidFile" };
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectPhotoType(bytes);
  if (!type) return { ok: false, error: "invalidFile" };

  const client = createSupabaseAdminClient();
  if (input.vehicleId) {
    const { data, error } = await client.from("vehicles").select("id").eq("id", input.vehicleId).maybeSingle();
    if (error) throw new WorkStoreError("vehicle", error.code);
    if (!data) return { ok: false, error: "invalidVehicle" };
  }

  const path = `${workerId}/${randomUUID()}.${type.extension}`;
  const upload = await client.storage.from(BUCKET).upload(path, bytes, { contentType: type.contentType, upsert: false });
  if (upload.error) throw new WorkStoreError("upload", upload.error.name);

  const { data, error } = await client.from("worker_work_reports").insert({
    worker_id: workerId,
    vehicle_id: input.vehicleId,
    title: input.title,
    difficulty: input.difficulty,
    duration_minutes: input.durationMinutes,
    completed_at: input.completedAt,
    notes: input.notes,
    photo_path: path,
    photo_content_type: type.contentType,
    photo_size_bytes: bytes.byteLength,
  }).select("id").single();
  if (error || !data) {
    await client.storage.from(BUCKET).remove([path]);
    if (error?.code === "23514" || error?.code === "22P02") return { ok: false, error: "failed" };
    throw new WorkStoreError("insert", error?.code);
  }
  return { ok: true, id: (data as { id: string }).id };
}

// ── Follow-up review ────────────────────────────────────────────────────────

type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

function personOf(user: AuthUser): { name: string; branch: string | null } {
  const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
  const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : "";
  const profile = user.user_metadata?.profile as { branch?: unknown } | undefined;
  const branch = typeof profile?.branch === "string" ? profile.branch.trim() : "";
  return { name: fullName || username || "—", branch: branch || null };
}

/** Every Worker account, plus anyone else with reports, with pending and total counts. */
export async function listWorkers(): Promise<WorkerSummary[]> {
  const client = createSupabaseAdminClient();
  const [users, reports] = await Promise.all([
    client.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    client.from("worker_work_reports").select("worker_id,status").limit(20000),
  ]);
  if (users.error) throw new WorkStoreError("users", users.error.code);
  if (reports.error) throw new WorkStoreError("counts", reports.error.code);
  const counts = new Map<string, { pending: number; total: number }>();
  for (const row of (reports.data ?? []) as { worker_id: string; status: WorkStatus }[]) {
    const entry = counts.get(row.worker_id) ?? { pending: 0, total: 0 };
    entry.total += 1;
    if (row.status === "pending") entry.pending += 1;
    counts.set(row.worker_id, entry);
  }
  return (users.data.users as AuthUser[])
    .filter((user) => resolveRoleFromAppMetadata(user.app_metadata) === "worker" || counts.has(user.id))
    .map((user) => ({ id: user.id, ...personOf(user), pending: counts.get(user.id)?.pending ?? 0, total: counts.get(user.id)?.total ?? 0 }));
}

export type WorkerReports = Readonly<{ worker: WorkerSummary; reports: WorkReport[] }>;

/** One worker's reports for review; null when the account is neither a Worker nor has reports. */
export async function loadWorkerReports(workerId: string): Promise<WorkerReports | null> {
  const client = createSupabaseAdminClient();
  const [user, rows] = await Promise.all([
    client.auth.admin.getUserById(workerId),
    client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).order("created_at", { ascending: false }).limit(500),
  ]);
  if (rows.error) throw new WorkStoreError("reports", rows.error.code);
  if (user.error && user.error.status !== 404) throw new WorkStoreError("worker", user.error.code);
  const reportRows = (rows.data ?? []) as unknown as ReportRow[];
  const account = user.data?.user as AuthUser | undefined;
  if (!account || (resolveRoleFromAppMetadata(account.app_metadata) !== "worker" && reportRows.length === 0)) return null;
  const reports = await toReports(client, reportRows);
  return {
    worker: { id: workerId, ...personOf(account), pending: reports.filter((report) => report.status === "pending").length, total: reports.length },
    reports,
  };
}

/**
 * Records the final decision on a pending report. The conditional update
 * (status = 'pending') makes concurrent decisions safe: only one wins.
 */
export async function decideReport(reviewerId: string, reportId: string, decision: WorkDecision, note: string | null): Promise<{ ok: true } | { ok: false; error: ReviewError }> {
  const client = createSupabaseAdminClient();
  const current = await client.from("worker_work_reports").select("worker_id,status").eq("id", reportId).maybeSingle();
  if (current.error) throw new WorkStoreError("current", current.error.code);
  if (!current.data) return { ok: false, error: "notFound" };
  const row = current.data as { worker_id: string; status: WorkStatus };
  if (row.worker_id === reviewerId) return { ok: false, error: "ownWork" };
  if (row.status !== "pending") return { ok: false, error: "alreadyReviewed" };

  const { data, error } = await client.from("worker_work_reports")
    .update({ status: decision, review_note: note, reviewed_by: reviewerId, reviewed_at: new Date().toISOString() })
    .eq("id", reportId).eq("status", "pending").select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "alreadyReviewed" };
    throw new WorkStoreError("decide", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true } : { ok: false, error: "alreadyReviewed" };
}
