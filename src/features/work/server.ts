import "server-only";
import { inChunks } from "@/lib/supabase/in-chunks";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { ROLE_BY_KEY } from "@/lib/roles";
import { serverBranchId } from "@/features/auth/session";
import { detectPhotoType, PHOTO_MAX_BYTES } from "@/features/photos/model";
import { displayNames } from "@/features/tracking/server";
import { findOrRegisterVehicle } from "@/features/vehicles/register";
import { todayWindow } from "@/features/tracking/model";
import { typeAvailableInBranch } from "@/features/excellence/model";
import { accountLabel } from "@/features/auth/display-name";
import {
  defaultPhotoMinimums, detectVoiceType, durationMinutes, MAX_PHOTOS, parseFinishInput, SUBMITTED_STATUSES, summarizeToday, TASK_TYPES, VOICE_MAX_BYTES, WORK_STATUSES,
  type ConditionItem, type ConditionValue, type Difficulty, type FuelLevel, type ReviewError, type StartInput, type TaskType, type PhotoMinimums, type TaskTypeNames, type TaskTypeOption,
  type PhotoPhase, type WorkDecision, type WorkError, type WorkerDashboardData, type WorkerSummary, type WorkReport, type WorkStatus,
} from "./model";
import { loadAccounts } from "@/features/auth/account-directory";

/**
 * Worker tasks: server-only tables `worker_work_reports` and
 * `worker_work_photos`, private buckets `worker-work-photos` and
 * `worker-work-voice` (migrations 20261207090000, 20261209100000). Callers
 * authorize `work:submit` (own tasks only) or `work:review` (finished tasks of
 * every Worker). Photos and recordings are served through short-lived signed URLs.
 */

const PHOTO_BUCKET = "worker-work-photos";
const VOICE_BUCKET = "worker-work-voice";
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
  title: string | null;
  task_type: TaskType | null;
  difficulty: Difficulty;
  started_at: string | null;
  duration_minutes: number | null;
  completed_at: string | null;
  notes: string | null;
  photo_path: string | null;
  voice_path: string | null;
  odometer_km: number | null;
  fuel_level: FuelLevel | null;
  condition_check: Record<ConditionItem, ConditionValue> | null;
  damage_notes: string | null;
  participant_ids: string[] | null;
  car_wash_participants: string[] | null;
  status: WorkStatus;
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  vehicle: { plate_number: string } | null;
  /** Names of an added type as they were when the task started (migration 20261209160000); null for built-in types. */
  task_type_names: TaskTypeNames | null;
  min_photos_before: number | null;
  min_photos_after: number | null;
  allotted_minutes: number | null;
};

const REPORT_COLUMNS = "id,worker_id,title,task_type,difficulty,started_at,duration_minutes,completed_at,notes,photo_path,voice_path,odometer_km,fuel_level,condition_check,damage_notes,participant_ids,car_wash_participants,status,review_note,reviewed_by,reviewed_at,created_at,task_type_names,min_photos_before,min_photos_after,allotted_minutes,vehicle:vehicles(plate_number)";

/** The task's own photo minimums; older reports use their type's defaults. */
function taskMinimums(row: Pick<ReportRow, "task_type" | "min_photos_before" | "min_photos_after">): PhotoMinimums {
  const fallback = defaultPhotoMinimums(row.task_type);
  return { before: row.min_photos_before ?? fallback.before, after: row.min_photos_after ?? fallback.after };
}

/** Adds every report's photos (before / after; a legacy single photo counts as "after"), voice recording, and participant names. */
async function toReports(client: Client, rows: readonly ReportRow[]): Promise<WorkReport[]> {
  if (rows.length === 0) return [];
  // In chunks: one URL with every id overflows the HTTP header limit, and the database returns at
  // most 1,000 rows per request, so a chunk holds as many reports as can have 1,000 photos.
  const photos = await inChunks(
    rows.map((row) => row.id),
    (chunk) => client.from("worker_work_photos").select("report_id,phase,path").in("report_id", chunk).order("created_at").limit(2 * MAX_PHOTOS * chunk.length),
    Math.max(1, Math.floor(1000 / (2 * MAX_PHOTOS))),
  );
  if (photos.error) throw new WorkStoreError("photos", photos.error.code);
  const photoPaths = new Map<string, Record<PhotoPhase, string[]>>();
  for (const row of rows) photoPaths.set(row.id, { before: [], after: row.photo_path ? [row.photo_path] : [] });
  for (const photo of (photos.data ?? []) as { report_id: string; phase: PhotoPhase; path: string }[]) photoPaths.get(photo.report_id)?.[photo.phase].push(photo.path);
  const allPhotos = [...photoPaths.values()].flatMap((sides) => [...sides.before, ...sides.after]);
  const voices = rows.map((row) => row.voice_path).filter((path): path is string => path !== null);
  const people = new Set<string>();
  for (const row of rows) {
    if (row.reviewed_by) people.add(row.reviewed_by);
    for (const id of row.participant_ids ?? []) people.add(id);
  }

  const [signedPhotos, signedVoices, names] = await Promise.all([
    allPhotos.length ? client.storage.from(PHOTO_BUCKET).createSignedUrls(allPhotos, SIGNED_URL_SECONDS) : Promise.resolve({ data: [] }),
    voices.length ? client.storage.from(VOICE_BUCKET).createSignedUrls(voices, SIGNED_URL_SECONDS) : Promise.resolve({ data: [] }),
    displayNames(client, [...people]),
  ]);
  const urls = new Map([...(signedPhotos.data ?? []), ...(signedVoices.data ?? [])].map((entry) => [entry.path, entry.signedUrl]));
  const signed = (paths: readonly string[]) => paths.map((path) => urls.get(path)).filter((url): url is string => Boolean(url));
  return rows.map((row) => ({
    id: row.id,
    workerId: row.worker_id,
    title: row.title,
    taskType: row.task_type,
    taskTypeNames: row.task_type_names,
    minPhotos: taskMinimums(row),
    difficulty: row.difficulty,
    startedAt: row.started_at,
    durationMinutes: row.duration_minutes,
    allottedMinutes: row.allotted_minutes,
    completedAt: row.completed_at,
    notes: row.notes,
    vehicle: row.vehicle?.plate_number ?? null,
    status: row.status,
    reviewNote: row.review_note,
    reviewedBy: row.reviewed_by ? names.get(row.reviewed_by)?.name ?? "—" : null,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    beforePhotoUrls: signed(photoPaths.get(row.id)?.before ?? []),
    afterPhotoUrls: signed(photoPaths.get(row.id)?.after ?? []),
    participants: (row.participant_ids ?? []).map((id) => names.get(id)?.name ?? "—"),
    carWashParticipants: row.car_wash_participants ?? [],
    voiceUrl: row.voice_path ? urls.get(row.voice_path) ?? null : null,
    inspection: row.odometer_km !== null && row.fuel_level !== null && row.condition_check !== null
      ? { odometerKm: row.odometer_km, fuelLevel: row.fuel_level, condition: row.condition_check, damageNotes: row.damage_notes }
      : null,
  }));
}

// ── Worker ──────────────────────────────────────────────────────────────────

/**
 * Task types usable in `branchId` (the caller's server-held branch, or the
 * branch a task is assigned in): every type the Admin has not hidden that is
 * for all branches or for this one (2026-12-12), built-in first.
 */
export async function listTaskTypeOptions(branchId: string | null): Promise<TaskTypeOption[]> {
  const { data, error } = await createSupabaseAdminClient().from("worker_task_types").select("key,builtin,names,min_photos_before,min_photos_after,allotted_minutes,branch_id,created_at").eq("hidden", false).limit(500);
  if (error) throw new WorkStoreError("types", error.code);
  const order = (key: string) => (TASK_TYPES as readonly string[]).indexOf(key);
  return ((data ?? []) as { key: TaskType; builtin: boolean; names: TaskTypeNames | null; min_photos_before: number; min_photos_after: number; allotted_minutes: number | null; branch_id: string | null; created_at: string }[])
    .filter((row) => typeAvailableInBranch(row.branch_id, branchId))
    .sort((a, b) => Number(b.builtin) - Number(a.builtin) || (a.builtin ? order(a.key) - order(b.key) : a.created_at.localeCompare(b.created_at)))
    .map((row) => ({ key: row.key, names: row.names, minPhotos: { before: row.min_photos_before, after: row.min_photos_after }, allottedMinutes: row.allotted_minutes }));
}

export type VehicleChoice = Readonly<{ id: string; plate: string; branch: string | null }>;

const NO_BRANCH = "00000000-0000-0000-0000-000000000000";

/** Vehicles a Worker may do a task on: those of their own server-held branch (branch isolation, 2026-12-15). */
export async function listVehicleChoices(branchId: string | null): Promise<VehicleChoice[]> {
  const { data, error } = await createSupabaseAdminClient().from("vehicles").select("id,plate_number,branch:branches(name)").eq("branch_id", branchId ?? NO_BRANCH).order("plate_number").limit(2000);
  if (error) throw new WorkStoreError("vehicles", error.code);
  return ((data ?? []) as unknown as { id: string; plate_number: string; branch: { name: string } | null }[])
    .map((row) => ({ id: row.id, plate: row.plate_number, branch: row.branch?.name ?? null }));
}

export type BranchChoice = Readonly<{ id: string; name: string }>;

/** Branches a vehicle added from the Start form can belong to, by name. */
export async function listBranchChoices(): Promise<BranchChoice[]> {
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").order("name").limit(1000);
  if (error) throw new WorkStoreError("branches", error.code);
  return (data ?? []) as BranchChoice[];
}

/** The Worker's own branch, the only one a vehicle added from the Start form can belong to (branch isolation, 2026-12-15). */
export async function listOwnBranchChoice(branchId: string | null): Promise<BranchChoice[]> {
  if (!branchId) return [];
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").eq("id", branchId).limit(1);
  if (error) throw new WorkStoreError("branches", error.code);
  return (data ?? []) as BranchChoice[];
}

export type ParticipantChoice = Readonly<{ id: string; name: string }>;

/**
 * Other Worker accounts of the caller's own branch (server-held branch) that
 * can take part in a task (names only), by name. Workers never see Workers of
 * other branches (user decision 2026-12-09); car-wash staff are added by name.
 * No branch yet: nobody.
 */
export async function listParticipantChoices(workerId: string, branchId: string | null): Promise<ParticipantChoice[]> {
  if (!branchId) return [];
  const users = await loadAccounts(createSupabaseAdminClient(), { branchId, roles: ["worker"] }).catch((error: { code?: string }) => { throw new WorkStoreError("participants", error.code); });
  return (users as AuthUser[])
    .filter((user) => user.id !== workerId && resolveRoleFromAppMetadata(user.app_metadata) === "worker" && serverBranchId(user.app_metadata) === branchId)
    .map((user) => ({ id: user.id, name: personOf(user).name }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

/** Most tasks shown on the Worker's "My work" page. */
export const OWN_REPORTS_LIMIT = 500;

/** Where a page of own tasks continues: the last task already shown. */
export type ReportCursor = Readonly<{ createdAt: string; id: string }>;

/**
 * The Worker's own tasks, newest first (then by id); `truncated` when more
 * exist. With `after`, the page continues after that task (keyset paging: no
 * task is read twice, even when a new one is added meanwhile). The "My work"
 * page and the dashboard card read the same list.
 */
export async function listOwnReports(workerId: string, limit = OWN_REPORTS_LIMIT, after?: ReportCursor): Promise<{ reports: WorkReport[]; truncated: boolean }> {
  const client = createSupabaseAdminClient();
  let query = client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId);
  if (after) query = query.or(`created_at.lt."${after.createdAt}",and(created_at.eq."${after.createdAt}",id.gt.${after.id})`);
  const { data, error } = await query.order("created_at", { ascending: false }).order("id").limit(limit + 1);
  if (error) throw new WorkStoreError("own", error.code);
  const rows = (data ?? []) as unknown as ReportRow[];
  return { reports: await toReports(client, rows.slice(0, limit)), truncated: rows.length > limit };
}

/**
 * The Worker dashboard: today's tasks (in progress, started or finished today,
 * Saudi day) and exact all-time counts per status, counted in the database.
 */
export async function loadWorkerDashboard(workerId: string, now: number): Promise<WorkerDashboardData> {
  const client = createSupabaseAdminClient();
  const { start, end } = todayWindow(now);
  const [rows, ...counts] = await Promise.all([
    client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).neq("status", "cancelled")
      .or(`status.eq.in_progress,and(completed_at.gte.${start},completed_at.lt.${end}),and(started_at.gte.${start},started_at.lt.${end})`)
      .order("created_at", { ascending: false }).limit(500),
    ...WORK_STATUSES.map((status) => client.from("worker_work_reports").select("id", { count: "exact", head: true }).eq("worker_id", workerId).eq("status", status)),
  ]);
  if (rows.error) throw new WorkStoreError("today", rows.error.code);
  const failed = counts.find((result) => result.error);
  if (failed?.error) throw new WorkStoreError("counts", failed.error.code);
  const reports = await toReports(client, (rows.data ?? []) as unknown as ReportRow[]);
  return {
    ...summarizeToday(reports, now),
    counts: Object.fromEntries(WORK_STATUSES.map((status, index) => [status, counts[index].count ?? 0])) as Record<WorkStatus, number>,
  };
}

export type Voice = Readonly<{ bytes: Uint8Array }>;

/**
 * "Start": stores the optional voice recording, then the task in progress
 * with the server's time. One task in progress per Worker (unique index).
 */
export async function startTask(workerId: string, branchId: string | null, input: StartInput, voice: Voice | null): Promise<{ ok: true; id: string } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  const type = await client.from("worker_task_types").select("hidden,branch_id").eq("key", input.taskType).maybeSingle();
  if (type.error) throw new WorkStoreError("type", type.error.code);
  const typeRow = type.data as { hidden: boolean; branch_id: string | null } | null;
  if (!typeRow || typeRow.hidden || !typeAvailableInBranch(typeRow.branch_id, branchId)) return { ok: false, error: "invalidTaskType" };
  if (input.vehicleId) {
    // Only a vehicle of the Worker's own branch (branch isolation, 2026-12-15).
    const { data, error } = await client.from("vehicles").select("id").eq("id", input.vehicleId).eq("branch_id", branchId ?? NO_BRANCH).maybeSingle();
    if (error) throw new WorkStoreError("vehicle", error.code);
    if (!data) return { ok: false, error: "invalidVehicle" };
  }
  if (input.participantIds.length > 0) {
    const allowed = new Set((await listParticipantChoices(workerId, branchId)).map((choice) => choice.id));
    if (input.participantIds.some((id) => !allowed.has(id))) return { ok: false, error: "invalidParticipants" };
  }
  const active = await client.from("worker_work_reports").select("id").eq("worker_id", workerId).eq("status", "in_progress").limit(1);
  if (active.error) throw new WorkStoreError("active", active.error.code);
  if ((active.data ?? []).length > 0) return { ok: false, error: "alreadyActive" };

  let vehicleId = input.vehicleId;
  if (input.newVehicle) {
    // Own branch only (branch isolation, 2026-12-15): the registered vehicle if the plate exists there, else a new one there.
    if (input.newVehicle.branchId !== branchId) return { ok: false, error: "invalidBranch" };
    const resolved = await findOrRegisterVehicle(client, input.newVehicle.plate, branchId, (operation, code) => new WorkStoreError(operation, code));
    if (!resolved.ok) return { ok: false, error: resolved.error === "plate" ? "invalidPlate" : resolved.error === "otherBranch" ? "plateOtherBranch" : "invalidBranch" };
    vehicleId = resolved.id;
  }

  let voicePath: string | null = null;
  let voiceType: ReturnType<typeof detectVoiceType> = null;
  if (voice) {
    if (voice.bytes.byteLength === 0) return { ok: false, error: "invalidVoice" };
    if (voice.bytes.byteLength > VOICE_MAX_BYTES) return { ok: false, error: "voiceTooLarge" };
    voiceType = detectVoiceType(voice.bytes);
    if (!voiceType) return { ok: false, error: "invalidVoice" };
    voicePath = `${workerId}/${randomUUID()}.${voiceType.extension}`;
    const upload = await client.storage.from(VOICE_BUCKET).upload(voicePath, voice.bytes, { contentType: voiceType.contentType, upsert: false });
    if (upload.error) throw new WorkStoreError("voiceUpload", upload.error.name);
  }

  const { data, error } = await client.from("worker_work_reports").insert({
    worker_id: workerId,
    vehicle_id: vehicleId,
    title: input.title,
    task_type: input.taskType,
    difficulty: input.difficulty,
    participant_ids: input.participantIds,
    car_wash_participants: input.carWashNames,
    status: "in_progress",
    started_at: new Date().toISOString(),
    voice_path: voicePath,
    voice_content_type: voiceType?.contentType ?? null,
    voice_size_bytes: voice ? voice.bytes.byteLength : null,
  }).select("id").single();
  if (error || !data) {
    if (voicePath) await client.storage.from(VOICE_BUCKET).remove([voicePath]);
    if (error?.code === "23505") return { ok: false, error: "alreadyActive" };
    if (error?.code === "23514" || error?.code === "22P02") return { ok: false, error: "failed" };
    throw new WorkStoreError("start", error?.code);
  }
  return { ok: true, id: (data as { id: string }).id };
}

/** The caller's own task, or null. */
type OwnTask = { status: WorkStatus; task_type: TaskType | null; started_at: string | null; min_photos_before: number | null; min_photos_after: number | null };
async function ownTask(client: Client, workerId: string, reportId: string): Promise<OwnTask | null> {
  const { data, error } = await client.from("worker_work_reports").select("status,task_type,started_at,min_photos_before,min_photos_after").eq("id", reportId).eq("worker_id", workerId).maybeSingle();
  if (error) throw new WorkStoreError("task", error.code);
  return data as OwnTask | null;
}

async function photoCount(client: Client, reportId: string, phase: PhotoPhase): Promise<number> {
  const { count, error } = await client.from("worker_work_photos").select("id", { count: "exact", head: true }).eq("report_id", reportId).eq("phase", phase);
  if (error) throw new WorkStoreError("photoCount", error.code);
  return count ?? 0;
}

/** Adds one "before" or "after" photo to the caller's task in progress; returns that side's new photo count. */
export async function addTaskPhoto(workerId: string, reportId: string, phase: PhotoPhase, bytes: Uint8Array): Promise<{ ok: true; count: number } | { ok: false; error: WorkError }> {
  if (bytes.byteLength === 0) return { ok: false, error: "invalidFile" };
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectPhotoType(bytes);
  if (!type) return { ok: false, error: "invalidFile" };

  const client = createSupabaseAdminClient();
  const task = await ownTask(client, workerId, reportId);
  if (!task) return { ok: false, error: "notFound" };
  if (task.status !== "in_progress") return { ok: false, error: "notActive" };
  if (await photoCount(client, reportId, phase) >= MAX_PHOTOS) return { ok: false, error: "tooManyPhotos" };

  const path = `${workerId}/${reportId}/${phase}-${randomUUID()}.${type.extension}`;
  const upload = await client.storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: type.contentType, upsert: false });
  if (upload.error) throw new WorkStoreError("upload", upload.error.name);
  const { error } = await client.from("worker_work_photos").insert({ report_id: reportId, phase, path, content_type: type.contentType, size_bytes: bytes.byteLength });
  if (error) {
    await client.storage.from(PHOTO_BUCKET).remove([path]);
    // The guard trigger: the task is no longer in progress, or the limit was reached concurrently.
    if (error.code === "23514") return { ok: false, error: (await ownTask(client, workerId, reportId))?.status === "in_progress" ? "tooManyPhotos" : "notActive" };
    throw new WorkStoreError("photoInsert", error.code);
  }
  return { ok: true, count: await photoCount(client, reportId, phase) };
}

/**
 * "Finish": checks the task's photo minimums on each side (before and after), records the server's time and
 * the calculated duration, and sends the task to review. The conditional
 * update (status = in_progress) makes a double finish or a finish racing a
 * cancel safe; the database re-checks the photo count and the inspection.
 */
export async function finishTask(workerId: string, reportId: string, raw: Readonly<Record<string, unknown>>): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  const task = await ownTask(client, workerId, reportId);
  if (!task) return { ok: false, error: "notFound" };
  if (task.status !== "in_progress" || !task.started_at || !task.task_type) return { ok: false, error: "notActive" };
  const parsed = parseFinishInput(raw, task.task_type);
  if (!parsed.ok) return parsed;
  const input = parsed.value;
  const [before, after] = await Promise.all([photoCount(client, reportId, "before"), photoCount(client, reportId, "after")]);
  const min = taskMinimums(task);
  if (before < min.before) return { ok: false, error: "beforePhotosRequired" };
  if (after < min.after) return { ok: false, error: "photosRequired" };

  const now = Date.now();
  const { data, error } = await client.from("worker_work_reports").update({
    status: "pending",
    completed_at: new Date(now).toISOString(),
    duration_minutes: durationMinutes(task.started_at, now),
    notes: input.notes,
    odometer_km: input.inspection?.odometerKm ?? null,
    fuel_level: input.inspection?.fuelLevel ?? null,
    condition_check: input.inspection?.condition ?? null,
    damage_notes: input.inspection?.damageNotes ?? null,
  }).eq("id", reportId).eq("worker_id", workerId).eq("status", "in_progress").select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "photosRequired" };
    throw new WorkStoreError("finish", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true } : { ok: false, error: "notActive" };
}

/** Cancels the caller's task in progress (started by mistake). It is kept, marked cancelled. */
export async function cancelTask(workerId: string, reportId: string): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("worker_work_reports").update({ status: "cancelled" })
    .eq("id", reportId).eq("worker_id", workerId).eq("status", "in_progress").select("id");
  if (error) throw new WorkStoreError("cancel", error.code);
  return (data ?? []).length === 1 ? { ok: true } : { ok: false, error: "notActive" };
}

// ── Follow-up review ────────────────────────────────────────────────────────

type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

function personOf(user: AuthUser): { name: string; branch: string | null } {
  const profile = user.user_metadata?.profile as { branch?: unknown } | undefined;
  const branch = typeof profile?.branch === "string" ? profile.branch.trim() : "";
  return { name: accountLabel(user), branch: branch || null };
}

/** Every Worker account, plus anyone else with finished tasks, with pending and total counts (finished tasks only). */
export async function listWorkers(): Promise<WorkerSummary[]> {
  const client = createSupabaseAdminClient();
  // Counts per worker from the database and only the accounts listed (2026-12-17): Worker accounts,
  // then anyone else with finished tasks; before, every account and every finished task were read.
  const [workerAccounts, counts] = await Promise.all([
    loadAccounts(client, { roles: ["worker", ROLE_BY_KEY.worker] }).catch((error: { code?: string }) => { throw new WorkStoreError("users", error.code); }),
    reportCounts(client),
  ]);
  const listed = new Set(workerAccounts.map((user) => user.id));
  const others = [...counts.keys()].filter((id) => !listed.has(id));
  const otherAccounts = others.length > 0
    ? await loadAccounts(client, { ids: others }).catch((error: { code?: string }) => { throw new WorkStoreError("users", error.code); })
    : [];
  // The account directory's order (by id), as when every account was read.
  return ([...workerAccounts, ...otherAccounts] as AuthUser[])
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .filter((user) => resolveRoleFromAppMetadata(user.app_metadata) === "worker" || counts.has(user.id))
    .map((user) => ({ id: user.id, ...personOf(user), pending: counts.get(user.id)?.pending ?? 0, total: counts.get(user.id)?.total ?? 0 }));
}

/** Finished tasks per worker (pending and all); the database counts them (migration 20261217100000), else they are counted here. */
async function reportCounts(client: ReturnType<typeof createSupabaseAdminClient>): Promise<Map<string, { pending: number; total: number }>> {
  const counts = new Map<string, { pending: number; total: number }>();
  const totals = await client.rpc("worker_report_counts", { p_statuses: [...SUBMITTED_STATUSES] });
  if (!totals.error) {
    for (const row of (totals.data ?? []) as { worker_id: string; pending: number; total: number }[]) counts.set(row.worker_id, { pending: row.pending, total: row.total });
    return counts;
  }
  if (totals.error.code !== "PGRST202" && totals.error.code !== "42883") throw new WorkStoreError("counts", totals.error.code);
  const reports = await client.from("worker_work_reports").select("worker_id,status").in("status", SUBMITTED_STATUSES).limit(20000);
  if (reports.error) throw new WorkStoreError("counts", reports.error.code);
  for (const row of (reports.data ?? []) as { worker_id: string; status: WorkStatus }[]) {
    const entry = counts.get(row.worker_id) ?? { pending: 0, total: 0 };
    entry.total += 1;
    if (row.status === "pending") entry.pending += 1;
    counts.set(row.worker_id, entry);
  }
  return counts;
}

export type WorkerReports = Readonly<{ worker: WorkerSummary; reports: WorkReport[] }>;

/** One worker's finished tasks for review; null when the account is neither a Worker nor has finished tasks. */
export async function loadWorkerReports(workerId: string): Promise<WorkerReports | null> {
  const client = createSupabaseAdminClient();
  const [user, rows] = await Promise.all([
    client.auth.admin.getUserById(workerId),
    client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).in("status", SUBMITTED_STATUSES).order("created_at", { ascending: false }).limit(500),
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
