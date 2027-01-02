import "server-only";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { signFiles } from "@/lib/supabase/signed-files";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { isSakakaBranchName, ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import { serverBranchId } from "@/features/auth/session";
import { isBannedUntil } from "@/features/view-as/model";
import { detectStoredImage, PHOTO_MAX_BYTES } from "@/features/photos/model";
import { displayNames } from "@/features/tracking/server";
import { findOrRegisterVehicle } from "@/features/vehicles/register";
import { todayWindow } from "@/features/tracking/model";
import { typeAvailableInBranch } from "@/features/excellence/model";
import { loadTaskTypeImages } from "@/features/excellence/task-type-images";
import { accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import {
  AUTO_CLOSE_TIMES, defaultPhotoMinimums, detectVoiceType, durationMinutes, isWashTaskType, MAX_PHOTOS, parseFinishInput, photoLimit, parseTaskEdit, SUBMITTED_STATUSES, summarizeToday, TASK_TYPES, VOICE_MAX_BYTES, WORK_STATUSES,
  type ConditionItem, type ConditionValue, type FuelLevel, type ReviewError, type StartInput, type TaskType, type PhotoMinimums, type TaskTypeNames, type TaskTypeOption,
  type PhotoKind, type TakenTask, type WorkDecision, type WorkError, type WorkerDashboardData, type WorkerSummary, type WorkReport, type WorkStatus,
  REVIEW_PAGE, readingsAsked, recentVehiclesFirst, takeReadings, usualTypesFirst, type OwnHabit, type ReadingRule, type TaskReadings,
  type ReviewCursor,
} from "./model";
import { loadAccounts } from "@/features/auth/account-directory";
import { heldMs, holdErrorOf, summarizeHolds } from "./holds";
import { loadHolds } from "./holds-server";
import { isActiveTaskRefusal, loadTaskLock } from "@/features/availability/server";
import { transferredTaskIds } from "@/features/faults/server";
import { eventNow, fileKey, putFile, syncContext, takeBackFile } from "@/features/offline/context";
import { offlineRecords } from "@/features/offline/ledger";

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
  started_at: string | null;
  duration_minutes: number | null;
  completed_at: string | null;
  notes: string | null;
  photo_path: string | null;
  voice_path: string | null;
  /** Recorded notes (migration 20261221120000; its final_description column is not used). */
  final_voice_path: string | null;
  odometer_km: number | null;
  fuel_level: FuelLevel | null;
  condition_check: Record<ConditionItem, ConditionValue> | null;
  damage_notes: string | null;
  participant_ids: string[] | null;
  car_wash_participants: string[] | null;
  status: WorkStatus;
  review_note: string | null;
  followup_rating: number | null;
  followup_stars: number | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  vehicle: { plate_number: string } | null;
  /** Names of an added type as they were when the task started (migration 20261209160000); null for built-in types. */
  task_type_names: TaskTypeNames | null;
  min_photos_before: number | null;
  min_photos_after: number | null;
  allotted_minutes: number | null;
  interrupts: string | null;
  /** Times the task went back to Follow-up after an appeal (migration 20261223110000). */
  reopened_count?: number | null;
  /** 'auto': closed by the database when its time ran out (migration 20261229120000). */
  close_reason: string | null;
};

const REPORT_COLUMNS = "id,worker_id,title,task_type,started_at,duration_minutes,completed_at,notes,photo_path,voice_path,final_voice_path,odometer_km,fuel_level,condition_check,damage_notes,participant_ids,car_wash_participants,status,review_note,followup_rating,followup_stars,reviewed_by,reviewed_at,created_at,task_type_names,min_photos_before,min_photos_after,allotted_minutes,interrupts,reopened_count,close_reason,vehicle:vehicles(plate_number)";

/** The task's own photo minimums; older reports use their type's defaults. */
function taskMinimums(row: Pick<ReportRow, "task_type" | "min_photos_before" | "min_photos_after">): PhotoMinimums {
  const fallback = defaultPhotoMinimums(row.task_type);
  return { before: row.min_photos_before ?? fallback.before, after: row.min_photos_after ?? fallback.after };
}

/** `readings` (migration 20261227190000) is not applied yet: the column is unknown, and no type asks for any. */
const missingReadings = (code: string | undefined) => code === "42703" || code === "PGRST204";

type ReadingsRow = { id: string; required_readings: ReadingRule | null; readings: TaskReadings };

/** The readings each report was asked for and given. */
async function loadReadings(client: Client, reportIds: readonly string[]): Promise<Map<string, ReadingsRow>> {
  const { data, error } = await inChunks([...reportIds], (chunk) => client.from("worker_work_reports").select("id,required_readings,readings").in("id", chunk));
  if (error) {
    if (missingReadings(error.code)) return new Map();
    throw new WorkStoreError("readings", error.code);
  }
  return new Map(((data ?? []) as ReadingsRow[]).map((row) => [row.id, row]));
}

/** Most photos one report can have: both sides, and the plate's. */
const REPORT_PHOTOS_MAX = 2 * MAX_PHOTOS + 1;

/** Adds every report's photos (plate / before / after; a legacy single photo counts as "after"), voice recordings, and participant names. */
async function toReports(client: Client, rows: readonly ReportRow[]): Promise<WorkReport[]> {
  if (rows.length === 0) return [];
  // In chunks: one URL with every id overflows the HTTP header limit, and the database returns at
  // most 1,000 rows per request, so a chunk holds as many reports as can have 1,000 photos.
  const photos = await inChunks(
    rows.map((row) => row.id),
    (chunk) => client.from("worker_work_photos").select("report_id,phase,path").in("report_id", chunk).order("created_at").limit(REPORT_PHOTOS_MAX * chunk.length),
    Math.max(1, Math.floor(1000 / REPORT_PHOTOS_MAX)),
  );
  if (photos.error) throw new WorkStoreError("photos", photos.error.code);
  const photoPaths = new Map<string, Record<PhotoKind, string[]>>();
  for (const row of rows) photoPaths.set(row.id, { plate: [], before: [], after: row.photo_path ? [row.photo_path] : [] });
  for (const photo of (photos.data ?? []) as { report_id: string; phase: PhotoKind; path: string }[]) photoPaths.get(photo.report_id)?.[photo.phase].push(photo.path);
  const allPhotos = [...photoPaths.values()].flatMap((sides) => [...sides.plate, ...sides.before, ...sides.after]);
  const voices = rows.flatMap((row) => [row.voice_path, row.final_voice_path]).filter((path): path is string => path !== null);
  const people = new Set<string>();
  for (const row of rows) {
    if (row.reviewed_by) people.add(row.reviewed_by);
    for (const id of row.participant_ids ?? []) people.add(id);
  }

  const now = Date.now();
  const cancelled = rows.filter((row) => row.status === "cancelled").map((row) => row.id);
  const [signedPhotos, signedVoices, names, holds, transferred, readings] = await Promise.all([
    signFiles(client, PHOTO_BUCKET, allPhotos, SIGNED_URL_SECONDS),
    signFiles(client, VOICE_BUCKET, voices, SIGNED_URL_SECONDS),
    displayNames(client, [...people]),
    loadHolds(client, rows.map((row) => row.id)),
    // Cancelled tasks that a fault report transferred to maintenance (2026-12-22); before that migration, none.
    transferredTaskIds(cancelled).catch((error: unknown) => { reportWorkError("transferred", error); return new Set<string>(); }),
    loadReadings(client, rows.map((row) => row.id)),
  ]);
  const signed = (paths: readonly string[]) => paths.map((path) => signedPhotos.urls.get(path)).filter((url): url is string => Boolean(url));
  return rows.map((row) => ({
    id: row.id,
    workerId: row.worker_id,
    title: row.title,
    taskType: row.task_type,
    taskTypeNames: row.task_type_names,
    minPhotos: taskMinimums(row),
    startedAt: row.started_at,
    durationMinutes: row.duration_minutes,
    allottedMinutes: row.allotted_minutes,
    completedAt: row.completed_at,
    notes: row.notes,
    vehicle: row.vehicle?.plate_number ?? null,
    status: row.status,
    reviewNote: row.review_note,
    followupRating: row.followup_rating,
    followupStars: row.followup_stars,
    reviewedBy: row.reviewed_by ? names.get(row.reviewed_by)?.name ?? "—" : null,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    platePhotoUrls: signed(photoPaths.get(row.id)?.plate ?? []),
    beforePhotoUrls: signed(photoPaths.get(row.id)?.before ?? []),
    afterPhotoUrls: signed(photoPaths.get(row.id)?.after ?? []),
    photoCounts: { before: photoPaths.get(row.id)?.before.length ?? 0, after: photoPaths.get(row.id)?.after.length ?? 0 },
    participants: (row.participant_ids ?? []).map((id) => names.get(id)?.name ?? "—"),
    carWashParticipants: row.car_wash_participants ?? [],
    reopenedCount: row.reopened_count ?? 0,
    voiceUrl: row.voice_path ? signedVoices.urls.get(row.voice_path) ?? null : null,
    notesVoiceUrl: row.final_voice_path ? signedVoices.urls.get(row.final_voice_path) ?? null : null,
    inspection: row.odometer_km !== null && row.fuel_level !== null && row.condition_check !== null
      ? { odometerKm: row.odometer_km, fuelLevel: row.fuel_level, condition: row.condition_check, damageNotes: row.damage_notes }
      : null,
    readingRule: readings.get(row.id)?.required_readings ?? undefined,
    readings: readings.get(row.id)?.readings,
    interrupts: row.interrupts,
    holds: summarizeHolds(holds.get(row.id) ?? [], now),
    ...(row.voice_path && signedVoices.gone.has(row.voice_path) ? { voiceGone: true } : {}),
    ...(row.final_voice_path && signedVoices.gone.has(row.final_voice_path) ? { notesVoiceGone: true } : {}),
    ...(row.close_reason === "auto" ? { autoClosed: true } : {}),
    ...(transferred.has(row.id) ? { transferred: true } : {}),
  }));
}

// ── Worker ──────────────────────────────────────────────────────────────────

/**
 * Task types usable in `branchId` (the caller's server-held branch, or the
 * branch a task is assigned in): every type the Admin has not hidden that is
 * for all branches or for this one (2026-12-12), built-in first. `washOnly`: wash types only
 * (Car Wash accounts, user decision 2026-12-19; `isWashTaskType`).
 */
export async function listTaskTypeOptions(branchId: string | null, washOnly = false): Promise<TaskTypeOption[]> {
  const columns = "key,builtin,names,min_photos_before,min_photos_after,allotted_minutes,branch_id,created_at";
  const read = (list: string) => createSupabaseAdminClient().from("worker_task_types").select(list).eq("hidden", false).limit(500);
  const [first, images] = await Promise.all([read(`${columns},readings`), loadTaskTypeImages()]);
  const { data, error } = first.error && missingReadings(first.error.code) ? await read(columns) : first;
  if (error) throw new WorkStoreError("types", error.code);
  const order = (key: string) => (TASK_TYPES as readonly string[]).indexOf(key);
  return ((data ?? []) as unknown as { key: TaskType; builtin: boolean; names: TaskTypeNames | null; min_photos_before: number; min_photos_after: number; allotted_minutes: number | null; branch_id: string | null; created_at: string; readings?: ReadingRule }[])
    .filter((row) => typeAvailableInBranch(row.branch_id, branchId) && (!washOnly || isWashTaskType(row.key, row.names)))
    .sort((a, b) => Number(b.builtin) - Number(a.builtin) || (a.builtin ? order(a.key) - order(b.key) : a.created_at.localeCompare(b.created_at)))
    .map((row) => ({ key: row.key, names: row.names, minPhotos: { before: row.min_photos_before, after: row.min_photos_after }, allottedMinutes: row.allotted_minutes, readings: row.readings, imageUrl: images.get(row.key) ?? null }));
}

/** `recent`: among the last vehicles the Worker worked on, offered as one press in the Start form. */
export type VehicleChoice = Readonly<{ id: string; plate: string; branch: string | null }>;

const NO_BRANCH = "00000000-0000-0000-0000-000000000000";

/**
 * The branches whose vehicles and Workers a task may involve: the caller's own server-held branch
 * (branch isolation, 2026-12-15), or for a Car Wash account every Sakaka branch (user decision
 * 2026-12-19), provided its own branch is one of them. No branch yet: none.
 */
export async function workBranchIds(role: SystemRoleKey | null, branchId: string | null): Promise<string[]> {
  if (!branchId) return [];
  if (role !== "carwash") return [branchId];
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").limit(1000);
  if (error) throw new WorkStoreError("branches", error.code);
  const sakaka = ((data ?? []) as BranchChoice[]).filter((branch) => isSakakaBranchName(branch.name)).map((branch) => branch.id);
  return sakaka.includes(branchId) ? sakaka : [];
}

/** Vehicles a task may be on: those of the given branches (see `workBranchIds`). */
export async function listVehicleChoices(branchIds: readonly string[]): Promise<VehicleChoice[]> {
  const { data, error } = await createSupabaseAdminClient().from("vehicles").select("id,plate_number,branch:branches(name)").in("branch_id", branchIds.length > 0 ? [...branchIds] : [NO_BRANCH]).order("plate_number").limit(2000);
  if (error) throw new WorkStoreError("vehicles", error.code);
  return ((data ?? []) as unknown as { id: string; plate_number: string; branch: { name: string } | null }[])
    .map((row) => ({ id: row.id, plate: row.plate_number, branch: row.branch?.name ?? null }));
}

/** Today's tasks (Asia/Riyadh, cancelled ones aside) on the vehicles of the given branches: what `sameTaskToday` refuses, known before the form is sent. */
export async function listTakenToday(branchIds: readonly string[]): Promise<TakenTask[]> {
  if (branchIds.length === 0) return [];
  const { start, end } = todayWindow(Date.now());
  const { data, error } = await createSupabaseAdminClient().from("worker_work_reports").select("id,task_type,created_at,vehicle:vehicles!inner(plate_number,branch_id)")
    .in("vehicle.branch_id", [...branchIds]).not("task_type", "is", null).neq("status", "cancelled").gte("created_at", start).lt("created_at", end).limit(2000);
  if (error) throw new WorkStoreError("taken", error.code);
  return ((data ?? []) as unknown as { id: string; task_type: string; created_at: string; vehicle: { plate_number: string } }[])
    .map((row) => ({ id: row.id, plate: row.vehicle.plate_number, taskType: row.task_type, at: row.created_at }));
}

export type BranchChoice = Readonly<{ id: string; name: string }>;

/** Branches a vehicle added from the Start form can belong to, by name. */
export async function listBranchChoices(): Promise<BranchChoice[]> {
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").order("name").limit(1000);
  if (error) throw new WorkStoreError("branches", error.code);
  return (data ?? []) as BranchChoice[];
}

/** The Worker's own branch, the only one a vehicle added from the Start form can belong to (branch isolation, 2026-12-15). */
export async function listOwnBranchChoice(branchIds: readonly string[]): Promise<BranchChoice[]> {
  if (branchIds.length === 0) return [];
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").in("id", [...branchIds]).order("name").limit(100);
  if (error) throw new WorkStoreError("branches", error.code);
  return (data ?? []) as BranchChoice[];
}

export type ParticipantChoice = Readonly<{ id: string; name: string; avatarUrl: string | null }>;

/**
 * Other Worker accounts of the given branches (see `workBranchIds`: the caller's own branch, or the
 * Sakaka branches for a Car Wash account) that can take part in a task (names only), by name. Workers
 * never see Workers of other branches (user decision 2026-12-09); car-wash staff are added by name.
 * No branch: nobody.
 */
export async function listParticipantChoices(workerId: string, branchIds: readonly string[]): Promise<ParticipantChoice[]> {
  if (branchIds.length === 0) return [];
  const branches = new Set(branchIds);
  const users = await loadAccounts(createSupabaseAdminClient(), { branchId: branchIds.length === 1 ? branchIds[0] : undefined, roles: ["worker"] }).catch((error: { code?: string }) => { throw new WorkStoreError("participants", error.code); });
  // A suspended or closed account takes part in nothing new.
  const now = Date.now();
  return (users as AuthUser[])
    .filter((user) => {
      const branch = serverBranchId(user.app_metadata);
      return user.id !== workerId && !isBannedUntil(user.banned_until, now) && resolveRoleFromAppMetadata(user.app_metadata) === "worker" && branch !== null && branches.has(branch);
    })
    .map((user) => ({ id: user.id, name: personOf(user).name, avatarUrl: avatarUrlOf(user) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

/** Own tasks looked at to know what the Worker usually does. */
const HABIT_TASKS = 60;

/**
 * What the Start form offers, the Worker's own habits first (2026-12-29): the types they do most and the last
 * vehicles they worked on. A list that cannot be read is null; without the habits the lists keep their usual order.
 */
export async function loadStartChoices(workerId: string, branchId: string | null, branchIds: readonly string[], washOnly = false) {
  const read = <T,>(source: string, load: Promise<T>): Promise<T | null> => load.catch((error: unknown) => { reportWorkError(source, error); return null; });
  const [vehicles, participants, branches, taskTypes, habits, taken] = await Promise.all([
    read("vehicles", listVehicleChoices(branchIds)),
    read("participants", listParticipantChoices(workerId, branchIds)),
    read("branches", listOwnBranchChoice(branchIds)),
    read("types", listTaskTypeOptions(branchId, washOnly)),
    read("habits", listOwnHabits(workerId)),
    read("taken", listTakenToday(branchIds)),
  ]);
  return { vehicles: vehicles && recentVehiclesFirst(vehicles, habits ?? []), participants, branches, taskTypes: taskTypes && usualTypesFirst(taskTypes, habits ?? []), taken };
}

async function listOwnHabits(workerId: string): Promise<OwnHabit[]> {
  const { data, error } = await createSupabaseAdminClient().from("worker_work_reports").select("task_type,vehicle_id").eq("worker_id", workerId).neq("status", "cancelled").order("created_at", { ascending: false }).limit(HABIT_TASKS);
  if (error) throw new WorkStoreError("habits", error.code);
  return ((data ?? []) as { task_type: string | null; vehicle_id: string | null }[]).map((row) => ({ taskType: row.task_type, vehicleId: row.vehicle_id }));
}

/** Most tasks read at once: a link to an older task on the "My work" page. */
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

/** How many tasks the Worker has in all ("My work" shows them page by page). */
export async function countOwnReports(workerId: string): Promise<number> {
  const { count, error } = await createSupabaseAdminClient().from("worker_work_reports").select("id", { count: "exact", head: true }).eq("worker_id", workerId);
  if (error) throw new WorkStoreError("ownCount", error.code);
  return count ?? 0;
}

/** The Worker's own task in progress, for the task card shown during an active task. */
export async function loadActiveReports(workerId: string): Promise<WorkReport[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).eq("status", "in_progress").order("created_at").limit(5);
  if (error) throw new WorkStoreError("active", error.code);
  return toReports(client, (data ?? []) as unknown as ReportRow[]);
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

/** Unique index refusing a second task of one type on one vehicle in one Riyadh day (migration 20261219140000). */
const SAME_DAY_INDEX = "worker_work_reports_vehicle_type_day_idx";

/**
 * "Start": stores the optional voice recording, then the task in progress
 * with the server's time. Car Wash accounts may have more than one task in progress.
 * `branchIds`: the branches whose vehicles and Workers the task may involve (`workBranchIds`).
 * Nobody starts a task of a type on a vehicle that already has one of that type today
 * (Asia/Riyadh, cancelled tasks aside; user decision 2026-12-19). `washOnly`: a Car Wash account,
 * which starts wash types only (user decision 2026-12-19).
 */
export async function startTask(workerId: string, branchId: string | null, input: StartInput, voice: Voice | null, branchIds: readonly string[] = branchId ? [branchId] : [], washOnly = false, taskId?: string): Promise<{ ok: true; id: string } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  // Recorded on the device: its id is the device's, and an earlier request may have stored it already.
  const sync = syncContext();
  if (sync && taskId) {
    const earlier = await client.from("worker_work_reports").select("worker_id").eq("id", taskId).maybeSingle();
    if (earlier.error) throw new WorkStoreError("earlier", earlier.error.code);
    if (earlier.data) return (earlier.data as { worker_id: string }).worker_id === workerId ? { ok: true, id: taskId } : { ok: false, error: "forbidden" };
  }
  const readType = (columns: string) => client.from("worker_task_types").select(columns).eq("key", input.taskType).maybeSingle();
  let type = await readType("hidden,branch_id,names,readings");
  if (type.error && missingReadings(type.error.code)) type = await readType("hidden,branch_id,names");
  if (type.error) throw new WorkStoreError("type", type.error.code);
  const typeRow = type.data as unknown as { hidden: boolean; branch_id: string | null; names: TaskTypeNames | null; readings?: ReadingRule } | null;
  if (!typeRow || typeRow.hidden || !typeAvailableInBranch(typeRow.branch_id, branchId)) return { ok: false, error: "invalidTaskType" };
  if (washOnly && !isWashTaskType(input.taskType, typeRow.names)) return { ok: false, error: "invalidTaskType" };
  const askedBefore = readingsAsked(typeRow.readings, "before");
  const before = takeReadings(input.readings, askedBefore);
  if (!before.ok) return before;
  if (input.vehicleId) {
    // Only a vehicle of the task's branches (branch isolation, 2026-12-15; Sakaka branches for a Car Wash, 2026-12-19).
    const { data, error } = await client.from("vehicles").select("id").eq("id", input.vehicleId).in("branch_id", branchIds.length > 0 ? [...branchIds] : [NO_BRANCH]).maybeSingle();
    if (error) throw new WorkStoreError("vehicle", error.code);
    if (!data) return { ok: false, error: "invalidVehicle" };
  }
  if (input.participantIds.length > 0) {
    const allowed = new Set((await listParticipantChoices(workerId, branchIds)).map((choice) => choice.id));
    if (input.participantIds.some((id) => !allowed.has(id))) return { ok: false, error: "invalidParticipants" };
  }
  // Refused early, before a vehicle is registered or a recording stored; the database decides again at the insert.
  if (!washOnly) {
    const active = await client.from("worker_work_reports").select("id").eq("worker_id", workerId).eq("status", "in_progress").limit(2);
    if (active.error) throw new WorkStoreError("active", active.error.code);
    const open = (active.data ?? []) as { id: string }[];
    const lock = await loadTaskLock(workerId);
    if (!lock || lock.some((item) => item.kind !== "work")) return { ok: false, error: "activeTask" };
    if (open.length > 0) {
      // Only a paused task makes room, for one task of higher priority.
      const pause = open.length === 1 ? summarizeHolds((await loadHolds(client, [open[0].id])).get(open[0].id) ?? [], Date.now()) : null;
      if (!pause?.paused || pause.priorityOpen) return { ok: false, error: "alreadyActive" };
    }
  }

  let vehicleId = input.vehicleId;
  if (input.newVehicle) {
    // The task's branches only (branch isolation, 2026-12-15; every Sakaka branch for a Car Wash, 2026-12-19):
    // the registered vehicle if the plate exists there, else a new one there.
    if (!branchIds.includes(input.newVehicle.branchId)) return { ok: false, error: "invalidBranch" };
    const resolved = await findOrRegisterVehicle(client, input.newVehicle.plate, input.newVehicle.branchId, (operation, code) => new WorkStoreError(operation, code));
    if (!resolved.ok) return { ok: false, error: resolved.error === "plate" ? "invalidPlate" : resolved.error === "otherBranch" ? "plateOtherBranch" : "invalidBranch" };
    vehicleId = resolved.id;
  }
  if (vehicleId && await sameTaskToday(client, vehicleId, input.taskType)) return { ok: false, error: "duplicateTask" };

  let voicePath: string | null = null;
  let voiceContentType: string | null = null;
  if (voice) {
    const stored = await storeVoice(client, workerId, voice);
    if (!stored.ok) return stored;
    voicePath = stored.path;
    voiceContentType = stored.contentType;
  }

  const { data, error } = await client.from("worker_work_reports").insert({
    worker_id: workerId,
    vehicle_id: vehicleId,
    // Written or recorded, never both.
    title: voice ? null : input.title,
    task_type: input.taskType,
    participant_ids: input.participantIds,
    car_wash_participants: input.carWashNames,
    status: "in_progress",
    started_at: new Date(eventNow()).toISOString(),
    // A task done without a connection counts on the day it was done, not the day it arrived.
    ...(sync?.late ? { created_at: new Date(sync.at).toISOString() } : {}),
    ...(taskId ? { id: taskId } : {}),
    voice_path: voicePath,
    voice_content_type: voiceContentType,
    voice_size_bytes: voice ? voice.bytes.byteLength : null,
    ...(askedBefore.length > 0 ? { readings: { before: before.value } } : {}),
  }).select("id").single();
  if (error || !data) {
    if (voicePath) await takeBackFile(client, VOICE_BUCKET, voicePath);
    if (isActiveTaskRefusal(error)) return { ok: false, error: "activeTask" };
    if (error?.code === "23505") return { ok: false, error: error.message.includes(SAME_DAY_INDEX) ? "duplicateTask" : "alreadyActive" };
    if (error?.code === "23514" || error?.code === "22P02") return { ok: false, error: "failed" };
    throw new WorkStoreError("start", error?.code);
  }
  return { ok: true, id: (data as { id: string }).id };
}

/** Checks a recording by its own bytes and stores it in the Worker's folder. */
async function storeVoice(client: Client, workerId: string, voice: Voice): Promise<{ ok: true; path: string; contentType: string } | { ok: false; error: WorkError }> {
  if (voice.bytes.byteLength === 0) return { ok: false, error: "invalidVoice" };
  if (voice.bytes.byteLength > VOICE_MAX_BYTES) return { ok: false, error: "voiceTooLarge" };
  const type = detectVoiceType(voice.bytes);
  if (!type) return { ok: false, error: "invalidVoice" };
  const path = `${workerId}/${fileKey()}.${type.extension}`;
  const failed = await putFile(client, VOICE_BUCKET, path, voice.bytes, type.contentType);
  if (failed) throw new WorkStoreError("voiceUpload", failed);
  return { ok: true, path, contentType: type.contentType };
}

/** Whether the vehicle already has a task of this type today (Asia/Riyadh), cancelled tasks aside. */
async function sameTaskToday(client: Client, vehicleId: string, taskType: TaskType): Promise<boolean> {
  const { start, end } = todayWindow(eventNow());
  const { data, error } = await client.from("worker_work_reports").select("id").eq("vehicle_id", vehicleId).eq("task_type", taskType)
    .neq("status", "cancelled").gte("created_at", start).lt("created_at", end).limit(1);
  if (error) throw new WorkStoreError("sameDay", error.code);
  return (data ?? []).length > 0;
}

/** The caller's own task, or null. */
type OwnTask = { status: WorkStatus; task_type: TaskType | null; started_at: string | null; min_photos_before: number | null; min_photos_after: number | null; allotted_minutes: number | null; /** Set while a task that closed by itself is taken up again for work that arrived late. */ close_after: string | null };
async function ownTask(client: Client, workerId: string, reportId: string): Promise<OwnTask | null> {
  const { data, error } = await client.from("worker_work_reports").select("status,task_type,started_at,min_photos_before,min_photos_after,allotted_minutes,close_after").eq("id", reportId).eq("worker_id", workerId).maybeSingle();
  if (error) throw new WorkStoreError("task", error.code);
  return data as OwnTask | null;
}

/**
 * Work recorded on the device without a connection may arrive after the task closed by itself (2026-12-29). The task is
 * then taken up again for a few minutes, so that its photos, notes and finish are stored like any others. False when it
 * did not close by itself, was reviewed since, or the Worker started another task.
 */
export async function reopenForLateWork(workerId: string, reportId: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient().rpc("work_report_reopen_late", { p_report: reportId, p_worker: workerId });
  if (error) throw new WorkStoreError("reopenLate", error.code);
  return data === true;
}

async function photoCount(client: Client, reportId: string, phase: PhotoKind): Promise<number> {
  const { count, error } = await client.from("worker_work_photos").select("id", { count: "exact", head: true }).eq("report_id", reportId).eq("phase", phase);
  if (error) throw new WorkStoreError("photoCount", error.code);
  return count ?? 0;
}

/** Adds one "before" or "after" photo, or the plate's, to the caller's task in progress; returns how many of its kind there are now. */
export async function addTaskPhoto(workerId: string, reportId: string, phase: PhotoKind, bytes: Uint8Array): Promise<{ ok: true; count: number } | { ok: false; error: WorkError }> {
  if (bytes.byteLength === 0) return { ok: false, error: "invalidFile" };
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectStoredImage(bytes);
  if (!type) return { ok: false, error: "invalidFile" };

  const client = createSupabaseAdminClient();
  const task = await ownTask(client, workerId, reportId);
  if (!task) return { ok: false, error: "notFound" };
  const path = `${workerId}/${reportId}/${phase}-${fileKey()}.${type.extension}`;
  if (syncContext()?.replay) {
    // Stored by an earlier request whose answer was lost.
    const earlier = await client.from("worker_work_photos").select("id").eq("report_id", reportId).eq("path", path).limit(1);
    if (earlier.error) throw new WorkStoreError("photoEarlier", earlier.error.code);
    if ((earlier.data ?? []).length > 0) return { ok: true, count: await photoCount(client, reportId, phase) };
  }
  if (task.status !== "in_progress") return { ok: false, error: "notActive" };
  if (await photoCount(client, reportId, phase) >= (phase === "plate" ? 1 : photoLimit(taskMinimums(task)[phase]))) return { ok: false, error: "tooManyPhotos" };

  const failed = await putFile(client, PHOTO_BUCKET, path, bytes, type.contentType);
  if (failed) throw new WorkStoreError("upload", failed);
  const { error } = await client.from("worker_work_photos").insert({ report_id: reportId, phase, path, content_type: type.contentType, size_bytes: bytes.byteLength });
  if (error) {
    await takeBackFile(client, PHOTO_BUCKET, path);
    // The guard trigger: the task is no longer in progress, or the limit was reached concurrently.
    if (error.code === "23514") return { ok: false, error: (await ownTask(client, workerId, reportId))?.status === "in_progress" ? "tooManyPhotos" : "notActive" };
    throw new WorkStoreError("photoInsert", error.code);
  }
  return { ok: true, count: await photoCount(client, reportId, phase) };
}

/**
 * "Finish": checks that each side (before and after) has the photos the task asks for (`addTaskPhoto` takes no more), records the server's time and
 * the calculated duration (without time on hold), and sends the task to review. The conditional
 * update (status = in_progress) makes a double finish or a finish racing a
 * cancel safe; the database re-checks the photo count and the inspection.
 */
export async function finishTask(workerId: string, reportId: string, raw: Readonly<Record<string, unknown>>): Promise<{ ok: true; status: "pending" | "recorded" } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  const task = await ownTask(client, workerId, reportId);
  if (!task) return { ok: false, error: "notFound" };
  // Finished by an earlier request whose answer was lost.
  if (syncContext()?.replay && !["in_progress", "cancelled"].includes(task.status)) return { ok: true, status: task.status === "recorded" ? "recorded" : "pending" };
  if (task.status !== "in_progress" || !task.started_at || !task.task_type) return { ok: false, error: "notActive" };
  const parsed = parseFinishInput(raw, task.task_type);
  if (!parsed.ok) return parsed;
  const input = parsed.value;
  const [before, after] = await Promise.all([photoCount(client, reportId, "before"), photoCount(client, reportId, "after")]);
  const min = taskMinimums(task);
  if (before < min.before) return { ok: false, error: "beforePhotosRequired" };
  if (after < min.after) return { ok: false, error: "photosRequired" };
  const own = (await loadReadings(client, [reportId])).get(reportId);
  const askedAfter = readingsAsked(own?.required_readings, "after");
  const given = takeReadings(input.readings, askedAfter);
  if (!given.ok) return given;
  const odometerBefore = own?.readings.before?.odometer;
  const odometerAfter = given.value.odometer;
  if (typeof odometerBefore === "number" && typeof odometerAfter === "number" && odometerAfter < odometerBefore) return { ok: false, error: "odometerLower" };

  const holds = (await loadHolds(client, [reportId])).get(reportId) ?? [];
  const now = Math.max(eventNow(), Date.parse(task.started_at));
  const taken = durationMinutes(task.started_at, now, heldMs(holds, now));
  // Taken up again for work that arrived late, but finished after its time had run out: it stays closed at that moment.
  const limit = task.close_after !== null && task.allotted_minutes !== null ? task.allotted_minutes * AUTO_CLOSE_TIMES : Infinity;
  const over = taken > limit;
  const { data, error } = await client.from("worker_work_reports").update({
    status: "pending",
    completed_at: new Date(over ? Math.max(now - (taken - limit) * 60_000, Date.parse(task.started_at)) : now).toISOString(),
    duration_minutes: over ? limit : taken,
    ...(over ? { close_reason: "auto" } : {}),
    notes: input.notes,
    odometer_km: input.inspection?.odometerKm ?? null,
    fuel_level: input.inspection?.fuelLevel ?? null,
    condition_check: input.inspection?.condition ?? null,
    damage_notes: input.inspection?.damageNotes ?? null,
    ...(askedAfter.length > 0 ? { readings: { ...own?.readings, after: given.value } } : {}),
  }).eq("id", reportId).eq("worker_id", workerId).eq("status", "in_progress").select("id,status");
  if (error) {
    if (holdErrorOf(error.message) === "onHold") return { ok: false, error: "onHold" };
    if (error.code === "23514") return { ok: false, error: "photosRequired" };
    throw new WorkStoreError("finish", error.code);
  }
  const finished = (data ?? [])[0] as { id: string; status: "pending" | "recorded" } | undefined;
  return finished ? { ok: true, status: finished.status } : { ok: false, error: "notActive" };
}

/** Saves the notes of the caller's own task while it is in progress (a paused one is locked, by the database). */
export async function editTask(workerId: string, reportId: string, raw: Readonly<Record<string, unknown>>): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  const parsed = parseTaskEdit(raw);
  if (!parsed.ok) return parsed;
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("worker_work_reports").update(parsed.value)
    .eq("id", reportId).eq("worker_id", workerId).eq("status", "in_progress").select("id");
  if (error) {
    if (holdErrorOf(error.message) === "onHold") return { ok: false, error: "onHold" };
    throw new WorkStoreError("edit", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true } : { ok: false, error: "notActive" };
}

/**
 * Records (or, with null, deletes) the voice form of the notes of the caller's own task
 * in progress. A recording replaces the written text. `url`: a short-lived link to play it.
 */
export async function setNotesVoice(workerId: string, reportId: string, voice: Voice | null): Promise<{ ok: true; url: string | null } | { ok: false; error: WorkError }> {
  const client = createSupabaseAdminClient();
  const current = await client.from("worker_work_reports").select("status,final_voice_path").eq("id", reportId).eq("worker_id", workerId).maybeSingle();
  if (current.error) throw new WorkStoreError("task", current.error.code);
  const task = current.data as { status: WorkStatus; final_voice_path: string | null } | null;
  if (!task) return { ok: false, error: "notFound" };
  if (task.status !== "in_progress") return { ok: false, error: "notActive" };
  if (voice && syncContext()?.replay && task.final_voice_path?.startsWith(`${workerId}/${fileKey()}.`)) return { ok: true, url: null };

  const stored = voice ? await storeVoice(client, workerId, voice) : null;
  if (stored && !stored.ok) return stored;
  const { data, error } = await client.from("worker_work_reports").update({
    final_voice_path: stored?.path ?? null,
    final_voice_content_type: stored?.contentType ?? null,
    final_voice_size_bytes: voice?.bytes.byteLength ?? null,
    ...(stored ? { notes: null } : {}),
  }).eq("id", reportId).eq("worker_id", workerId).eq("status", "in_progress").select("id");
  if (error || (data ?? []).length !== 1) {
    if (stored) await takeBackFile(client, VOICE_BUCKET, stored.path);
    if (error && holdErrorOf(error.message) === "onHold") return { ok: false, error: "onHold" };
    if (error) throw new WorkStoreError("notesVoice", error.code);
    return { ok: false, error: "notActive" };
  }
  if (task.final_voice_path && task.final_voice_path !== stored?.path) await client.storage.from(VOICE_BUCKET).remove([task.final_voice_path]);
  if (!stored) return { ok: true, url: null };
  const signed = await client.storage.from(VOICE_BUCKET).createSignedUrl(stored.path, SIGNED_URL_SECONDS);
  return { ok: true, url: signed.data?.signedUrl ?? null };
}

// ── Follow-up review ────────────────────────────────────────────────────────

type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown>; banned_until?: string | null };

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
    .map((user) => {
      const entry = counts.get(user.id);
      return { id: user.id, ...personOf(user), avatarUrl: avatarUrlOf(user), pending: entry?.pending ?? 0, total: entry?.total ?? 0, lastSubmittedAt: entry?.lastSubmittedAt ?? null, lastReviewedAt: entry?.lastReviewedAt ?? null };
    });
}

type ReportActivity = { pending: number; total: number; lastSubmittedAt: string | null; lastReviewedAt: string | null };

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a);

/**
 * Finished tasks per worker (pending and all) with the latest submission and decision dates. The database
 * aggregates them (`worker_report_activity`, migration 20261222100000); until it is applied, they are counted
 * here from the rows, as before 20261217100000 (the older `worker_report_counts` has no dates).
 */
async function reportCounts(client: ReturnType<typeof createSupabaseAdminClient>): Promise<Map<string, ReportActivity>> {
  const counts = new Map<string, ReportActivity>();
  const missing = (code: string | undefined) => code === "PGRST202" || code === "42883";
  const activity = await client.rpc("worker_report_activity", { p_statuses: [...SUBMITTED_STATUSES] });
  if (!activity.error) {
    for (const row of (activity.data ?? []) as { worker_id: string; pending: number; total: number; last_submitted_at: string | null; last_reviewed_at: string | null }[]) {
      counts.set(row.worker_id, { pending: row.pending, total: row.total, lastSubmittedAt: row.last_submitted_at, lastReviewedAt: row.last_reviewed_at });
    }
    return counts;
  }
  if (!missing(activity.error.code)) throw new WorkStoreError("counts", activity.error.code);
  const reports = await client.from("worker_work_reports").select("worker_id,status,created_at,reviewed_at").in("status", SUBMITTED_STATUSES).limit(20000);
  if (reports.error) throw new WorkStoreError("counts", reports.error.code);
  for (const row of (reports.data ?? []) as { worker_id: string; status: WorkStatus; created_at: string; reviewed_at: string | null }[]) {
    const entry = counts.get(row.worker_id) ?? { pending: 0, total: 0, lastSubmittedAt: null, lastReviewedAt: null };
    entry.total += 1;
    if (row.status === "pending") entry.pending += 1;
    entry.lastSubmittedAt = later(entry.lastSubmittedAt, row.created_at);
    entry.lastReviewedAt = later(entry.lastReviewedAt, row.reviewed_at);
    counts.set(row.worker_id, entry);
  }
  return counts;
}

export type WorkerReports = Readonly<{ worker: WorkerSummary; /** The first batch, in review order (`listReviewReports`). */ reports: WorkReport[]; hasMore: boolean }>;

/** One worker's finished tasks for review; null when the account is neither a Worker nor has finished tasks. */
export async function loadWorkerReports(workerId: string): Promise<WorkerReports | null> {
  const client = createSupabaseAdminClient();
  const count = (statuses: readonly WorkStatus[]) => client.from("worker_work_reports").select("id", { count: "exact", head: true }).eq("worker_id", workerId).in("status", [...statuses]);
  const [user, page, pending, total] = await Promise.all([client.auth.admin.getUserById(workerId), listReviewReports(workerId), count(["pending"]), count(SUBMITTED_STATUSES)]);
  const failed = pending.error ?? total.error;
  if (failed) throw new WorkStoreError("reportCounts", failed.code);
  if (user.error && user.error.status !== 404) throw new WorkStoreError("worker", user.error.code);
  const account = user.data?.user as AuthUser | undefined;
  if (!account || (resolveRoleFromAppMetadata(account.app_metadata) !== "worker" && page.reports.length === 0)) return null;
  return { worker: { id: workerId, ...personOf(account), avatarUrl: avatarUrlOf(account), pending: pending.count ?? 0, total: total.count ?? 0 }, ...page };
}

/**
 * A Worker's finished tasks in review order: those awaiting review (oldest first), then the decided ones
 * (newest decision first), from after `cursor`. Keyset paging, so no task is skipped or read twice.
 */
export async function listReviewReports(workerId: string, cursor: ReviewCursor | null = null, limit = REVIEW_PAGE): Promise<{ reports: WorkReport[]; hasMore: boolean }> {
  const client = createSupabaseAdminClient();
  const rows: ReportRow[] = [];
  if (cursor?.phase !== "decided") {
    let query = client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).eq("status", "pending");
    if (cursor) query = query.or(`created_at.gt."${cursor.at}",and(created_at.eq."${cursor.at}",id.gt.${cursor.id})`);
    const { data, error } = await query.order("created_at").order("id").limit(limit + 1);
    if (error) throw new WorkStoreError("reports", error.code);
    rows.push(...(data ?? []) as unknown as ReportRow[]);
  }
  if (rows.length <= limit) {
    let query = client.from("worker_work_reports").select(REPORT_COLUMNS).eq("worker_id", workerId).in("status", ["approved", "rejected"]);
    if (cursor?.phase === "decided") query = query.or(`reviewed_at.lt."${cursor.at}",and(reviewed_at.eq."${cursor.at}",id.gt.${cursor.id})`);
    const { data, error } = await query.order("reviewed_at", { ascending: false }).order("id").limit(limit + 1 - rows.length);
    if (error) throw new WorkStoreError("reports", error.code);
    rows.push(...(data ?? []) as unknown as ReportRow[]);
  }
  return { reports: await withArrival(await toReports(client, rows.slice(0, limit))), hasMore: rows.length > limit };
}

/** One task of this person, whatever its status, with its photos and recordings; null when it is not theirs. Callers authorize first. */
export async function loadPersonReport(workerId: string, reportId: string): Promise<WorkReport | null> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("worker_work_reports").select(REPORT_COLUMNS).eq("id", reportId).eq("worker_id", workerId).maybeSingle();
  if (error) throw new WorkStoreError("personReport", error.code);
  return data ? (await withArrival(await toReports(client, [data as unknown as ReportRow])))[0] : null;
}

/** For whoever judges a task: which ones were recorded without a connection, on the device's own clock. */
async function withArrival(reports: WorkReport[]): Promise<WorkReport[]> {
  const arrived = await offlineRecords(reports.map((report) => report.id), ["work.finish"]).catch(() => null);
  return arrived?.size ? reports.map((report) => { const record = arrived.get(report.id); return record ? { ...report, arrivedAt: record.receivedAt } : report; }) : reports;
}

/** The Workers credited with each report: its creator, plus the participants when a Car wash account created it. */
export async function creditedWorkerIds(reportIds: readonly string[]): Promise<Map<string, string[]>> {
  if (reportIds.length === 0) return new Map();
  const { data, error } = await createSupabaseAdminClient().from("worker_work_reports")
    .select("id,worker_id,participant_ids,credit_participants").in("id", [...reportIds]);
  if (error) throw new WorkStoreError("credited", error.code);
  return new Map(((data ?? []) as { id: string; worker_id: string; participant_ids: string[] | null; credit_participants: boolean | null }[])
    .map((row) => [row.id, [row.worker_id, ...(row.credit_participants ? row.participant_ids ?? [] : [])]]));
}

/**
 * Records the final decision on a pending report. The conditional update
 * (status = 'pending') makes concurrent decisions safe: only one wins.
 * Follow-up's points (0–10) and stars (1–10) are kept with an approval only.
 */
export async function decideReport(reviewerId: string, reportId: string, decision: WorkDecision, note: string | null, rating: number | null = null, stars: number | null = null): Promise<{ ok: true } | { ok: false; error: ReviewError }> {
  const client = createSupabaseAdminClient();
  const current = await client.from("worker_work_reports").select("worker_id,status").eq("id", reportId).maybeSingle();
  if (current.error) throw new WorkStoreError("current", current.error.code);
  if (!current.data) return { ok: false, error: "notFound" };
  const row = current.data as { worker_id: string; status: WorkStatus };
  if (row.worker_id === reviewerId) return { ok: false, error: "ownWork" };
  if (row.status !== "pending") return { ok: false, error: "alreadyReviewed" };

  const { data, error } = await client.from("worker_work_reports")
    .update({ status: decision, review_note: note, followup_rating: decision === "approved" ? rating : null, followup_stars: decision === "approved" ? stars : null, reviewed_by: reviewerId, reviewed_at: new Date().toISOString() })
    .eq("id", reportId).eq("status", "pending").select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "alreadyReviewed" };
    throw new WorkStoreError("decide", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true } : { ok: false, error: "alreadyReviewed" };
}
