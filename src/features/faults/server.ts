import "server-only";
import { eventNow, fileKey, putFile, syncContext, takeBackFile } from "@/features/offline/context";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inChunks } from "@/lib/supabase/in-chunks";
import { signFiles } from "@/lib/supabase/signed-files";
import { displayNames } from "@/features/tracking/server";
import { detectStoredImage, PHOTO_MAX_BYTES } from "@/features/photos/model";
import { detectVoiceType, VOICE_MAX_BYTES } from "@/features/work/model";
import { SCOPE_VEHICLE, scopeConditions, withScope } from "@/features/maintenance/scope";
import { loadScope, type Actor } from "@/features/maintenance/server";
import type { Locale } from "@/i18n/config";
import {
  DEFAULT_FAULT_ACTION, FAULT_PHOTOS_MAX, faultErrorOf, isFaultAction, sortFaultCategories, sortFaultReports,
  type FaultAction, type FaultCategoryNames, type FaultError, type FaultLevel, type FaultReport, type FaultReportCategory,
} from "./model";

/**
 * Fault reports «اكتشاف عطل» (migration 20261223140000): server-only tables `vehicle_fault_categories`,
 * `vehicle_fault_reports`, `vehicle_fault_photos`. Photos go to the private bucket `worker-work-photos` (90-day
 * image retention), recordings to `worker-work-voice`; both are served through short-lived signed URLs. Callers
 * authorize: `work:submit` (the reporting Worker, own task only), `maintenance:manage` (Supervisor, own scope),
 * `fault-types:manage` (Admin, categories).
 */

const PHOTO_BUCKET = "worker-work-photos";
const VOICE_BUCKET = "worker-work-voice";
const SIGNED_URL_SECONDS = 300;
/** Photos can be added to a new report for this long (they are sent one by one after it is created). */
const PHOTO_WINDOW_MS = 60 * 60_000;
/** Most open reports listed for a Supervisor. */
const OPEN_LIMIT = 200;

type Client = ReturnType<typeof createSupabaseAdminClient>;
/** A table of migration 20261223140000 is not there yet. */
const missingTable = (code: string | undefined) => code === "42P01" || code === "PGRST205" || code === "PGRST200";
type Result<T = undefined> = { ok: true; value: T } | { ok: false; error: FaultError };

export class FaultStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`faults ${operation} failed (${code ?? "unknown"})`);
    this.name = "FaultStoreError";
    this.code = code;
  }
}

export function reportFaultError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `faults:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

// ── Categories (Admin) ──────────────────────────────────────────────────────

type CategoryRow = { id: string; names: FaultCategoryNames; level: FaultLevel; hidden: boolean; updated_at: string };
const toCategory = (row: CategoryRow): FaultReportCategory => ({ id: row.id, names: row.names, level: row.level, hidden: row.hidden, updatedAt: row.updated_at });

/** Every category (`visibleOnly`: those Workers can pick), visible first, by name. */
export async function listFaultReportCategories(locale: Locale, visibleOnly = false): Promise<FaultReportCategory[]> {
  let query = createSupabaseAdminClient().from("vehicle_fault_categories").select("id,names,level,hidden,updated_at");
  if (visibleOnly) query = query.eq("hidden", false);
  const { data, error } = await query.limit(500);
  if (error) throw new FaultStoreError("categories", error.code);
  return sortFaultCategories(((data ?? []) as CategoryRow[]).map(toCategory), locale);
}

export async function createFaultReportCategory(adminId: string, names: FaultCategoryNames, level: FaultLevel): Promise<Result> {
  const { error } = await createSupabaseAdminClient().from("vehicle_fault_categories").insert({ names, level, created_by: adminId, updated_by: adminId });
  if (error) {
    if (error.code === "23514") return { ok: false, error: "invalidNames" };
    throw new FaultStoreError("createCategory", error.code);
  }
  return { ok: true, value: undefined };
}

/** New names and level; reports already made keep the names and level they were made with. */
export async function updateFaultReportCategory(adminId: string, id: string, names: FaultCategoryNames, level: FaultLevel): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("vehicle_fault_categories").update({ names, level, updated_by: adminId }).eq("id", id).select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "invalidNames" };
    throw new FaultStoreError("updateCategory", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true, value: undefined } : { ok: false, error: "notFound" };
}

export async function setFaultReportCategoryHidden(adminId: string, id: string, hidden: boolean): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("vehicle_fault_categories").update({ hidden, updated_by: adminId }).eq("id", id).select("id");
  if (error) throw new FaultStoreError("hideCategory", error.code);
  return (data ?? []).length > 0 ? { ok: true, value: undefined } : { ok: false, error: "notFound" };
}

/** Deletes a category no report uses (the database refuses otherwise: hide it instead). */
export async function deleteFaultReportCategory(id: string): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("vehicle_fault_categories").delete().eq("id", id).select("id");
  if (error) {
    if (error.code === "23503") return { ok: false, error: "inUse" };
    throw new FaultStoreError("deleteCategory", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true, value: undefined } : { ok: false, error: "notFound" };
}

// ── Reporting (Worker) ──────────────────────────────────────────────────────

/** What the "Fault detected" dialog needs for the Worker's own task: the categories, what the task's type does, and an earlier report. */
export type FaultForm = Readonly<{ categories: FaultReportCategory[]; action: FaultAction; plate: string | null; reportedAt: string | null }>;

export async function loadFaultForm(workerId: string, reportId: string, locale: Locale): Promise<Result<FaultForm>> {
  const client = createSupabaseAdminClient();
  const { data: task, error } = await client.from("worker_work_reports").select("id,status,task_type,vehicle_id,vehicle:vehicles(plate_number)")
    .eq("id", reportId).eq("worker_id", workerId).maybeSingle();
  if (error) throw new FaultStoreError("formTask", error.code);
  const row = task as unknown as { status: string; task_type: string | null; vehicle_id: string | null; vehicle: { plate_number: string } | null } | null;
  if (!row) return { ok: false, error: "notFound" };
  if (row.status !== "in_progress") return { ok: false, error: "notActive" };
  if (!row.vehicle_id) return { ok: false, error: "noVehicle" };
  const [categories, type, earlier] = await Promise.all([
    listFaultReportCategories(locale, true),
    row.task_type ? client.from("worker_task_types").select("fault_action").eq("key", row.task_type).maybeSingle() : Promise.resolve({ data: null, error: null }),
    client.from("vehicle_fault_reports").select("created_at").eq("report_id", reportId).maybeSingle(),
  ]);
  if (type.error) throw new FaultStoreError("formType", type.error.code);
  if (earlier.error) throw new FaultStoreError("formEarlier", earlier.error.code);
  const action = (type.data as { fault_action?: unknown } | null)?.fault_action;
  return {
    ok: true,
    value: {
      categories,
      action: isFaultAction(action) ? action : DEFAULT_FAULT_ACTION,
      plate: row.vehicle?.plate_number ?? null,
      reportedAt: (earlier.data as { created_at: string } | null)?.created_at ?? null,
    },
  };
}

/** What the fault dialog needs without a connection: the categories, and what a report does to a task of each type. */
export type FaultBasics = Readonly<{ categories: FaultReportCategory[]; actions: Readonly<Record<string, FaultAction>> }>;
export async function loadFaultBasics(locale: Locale): Promise<FaultBasics> {
  const [categories, types] = await Promise.all([listFaultReportCategories(locale, true), createSupabaseAdminClient().from("worker_task_types").select("key,fault_action").limit(500)]);
  if (types.error) throw new FaultStoreError("basics", types.error.code);
  return { categories, actions: Object.fromEntries(((types.data ?? []) as { key: string; fault_action: unknown }[]).flatMap((type) => isFaultAction(type.fault_action) ? [[type.key, type.fault_action]] : [])) };
}

/**
 * Reports a fault on the Worker's own task in progress: stores the recording, then creates the report in one
 * database transaction (which also ends the task when its type says "transfer", and warns the supervisor).
 * The recording is removed again when the report is refused.
 */
export async function createFaultReport(workerId: string, reportId: string, input: Readonly<{ categoryId: string; description: string | null; voice: Uint8Array | null }>): Promise<Result<{ faultId: string; transferred: boolean }>> {
  const client = createSupabaseAdminClient();
  if (syncContext()?.replay) {
    // Reported by an earlier request whose answer was lost.
    const earlier = await client.from("vehicle_fault_reports").select("id,transferred").eq("report_id", reportId).eq("reporter_id", workerId).maybeSingle();
    if (earlier.error) throw new FaultStoreError("earlier", earlier.error.code);
    const found = earlier.data as { id: string; transferred: boolean } | null;
    if (found) return { ok: true, value: { faultId: found.id, transferred: found.transferred } };
  }
  let voice: { path: string; contentType: string; size: number } | null = null;
  if (input.voice) {
    if (input.voice.byteLength === 0) return { ok: false, error: "invalidVoice" };
    if (input.voice.byteLength > VOICE_MAX_BYTES) return { ok: false, error: "voiceTooLarge" };
    const type = detectVoiceType(input.voice);
    if (!type) return { ok: false, error: "invalidVoice" };
    const path = `${workerId}/faults/${fileKey()}.${type.extension}`;
    const failed = await putFile(client, VOICE_BUCKET, path, input.voice, type.contentType);
    if (failed) throw new FaultStoreError("voiceUpload", failed);
    voice = { path, contentType: type.contentType, size: input.voice.byteLength };
  }
  const { data, error } = await client.rpc("vehicle_fault_report_create", {
    p_reporter: workerId,
    p_report: reportId,
    p_category: input.categoryId,
    p_description: input.description,
    p_voice_path: voice?.path ?? null,
    p_voice_content_type: voice?.contentType ?? null,
    p_voice_size: voice?.size ?? null,
  });
  if (error) {
    if (voice) await takeBackFile(client, VOICE_BUCKET, voice.path);
    const known = faultErrorOf(error.message);
    if (known) return { ok: false, error: known };
    if (error.code === "23505") return { ok: false, error: "alreadyReported" };
    throw new FaultStoreError("create", error.code);
  }
  const row = ((data ?? []) as { fault_id: string; transferred: boolean }[])[0];
  if (!row) throw new FaultStoreError("create", "no_row");
  return { ok: true, value: { faultId: row.fault_id, transferred: row.transferred } };
}

/** Adds one photo to the Worker's own report, within an hour of reporting (photos follow the report one by one). */
export async function addFaultPhoto(workerId: string, faultId: string, bytes: Uint8Array): Promise<Result<{ count: number }>> {
  if (bytes.byteLength === 0) return { ok: false, error: "invalidFile" };
  if (bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectStoredImage(bytes);
  if (!type) return { ok: false, error: "invalidFile" };
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("vehicle_fault_reports").select("id,created_at").eq("id", faultId).eq("reporter_id", workerId).maybeSingle();
  if (error) throw new FaultStoreError("photoReport", error.code);
  const fault = data as { created_at: string } | null;
  if (!fault) return { ok: false, error: "notFound" };
  const path = `${workerId}/faults/${faultId}/${fileKey()}.${type.extension}`;
  if (syncContext()?.replay) {
    const earlier = await client.from("vehicle_fault_photos").select("id").eq("fault_id", faultId).eq("path", path).limit(1);
    if (earlier.error) throw new FaultStoreError("photoEarlier", earlier.error.code);
    if ((earlier.data ?? []).length > 0) return { ok: true, value: { count: await faultPhotoCount(client, faultId) } };
  }
  // Taken within the hour, however long it took to arrive.
  if (eventNow() - Date.parse(fault.created_at) > PHOTO_WINDOW_MS) return { ok: false, error: "notActive" };
  if (await faultPhotoCount(client, faultId) >= FAULT_PHOTOS_MAX) return { ok: false, error: "tooManyPhotos" };

  const failed = await putFile(client, PHOTO_BUCKET, path, bytes, type.contentType);
  if (failed) throw new FaultStoreError("photoUpload", failed);
  const inserted = await client.from("vehicle_fault_photos").insert({ fault_id: faultId, path, content_type: type.contentType, size_bytes: bytes.byteLength });
  if (inserted.error) {
    await takeBackFile(client, PHOTO_BUCKET, path);
    if (faultErrorOf(inserted.error.message) === "tooManyPhotos") return { ok: false, error: "tooManyPhotos" };
    throw new FaultStoreError("photoInsert", inserted.error.code);
  }
  return { ok: true, value: { count: await faultPhotoCount(client, faultId) } };
}

async function faultPhotoCount(client: Client, faultId: string): Promise<number> {
  const { count, error } = await client.from("vehicle_fault_photos").select("id", { count: "exact", head: true }).eq("fault_id", faultId);
  if (error) throw new FaultStoreError("photoCount", error.code);
  return count ?? 0;
}

/** Which of the Worker's tasks ended as transferred to maintenance (shown instead of "cancelled"). */
export async function transferredTaskIds(reportIds: readonly string[]): Promise<Set<string>> {
  if (reportIds.length === 0) return new Set();
  const { data, error } = await inChunks<{ report_id: string }>(reportIds, (chunk) => createSupabaseAdminClient().from("vehicle_fault_reports").select("report_id").in("report_id", chunk).eq("transferred", true));
  if (error && missingTable(error.code)) return new Set();
  if (error) throw new FaultStoreError("transferred", error.code);
  return new Set(data.map((row) => row.report_id));
}

// ── Supervisor ──────────────────────────────────────────────────────────────

const REPORT_COLUMNS = [
  "id", "vehicle_id", "branch_id", "report_id", "reporter_id", "category_names", "level", "description", "voice_path", "transferred",
  "supervisor_id", "card_id", "created_at",
  "vehicle:vehicles(plate_number)", "branch:branches(name)", "task:worker_work_reports(task_type,task_type_names)",
  "card:maintenance_cards(card_number)", "photos:vehicle_fault_photos(path,created_at)",
].join(",");

type ReportRow = {
  id: string; vehicle_id: string; branch_id: string; report_id: string | null; reporter_id: string; category_names: FaultCategoryNames;
  level: FaultLevel; description: string | null; voice_path: string | null; transferred: boolean; supervisor_id: string | null;
  card_id: string | null; created_at: string;
  vehicle: { plate_number: string } | null; branch: { name: string } | null;
  task: { task_type: string | null; task_type_names: Record<Locale, string> | null } | null;
  card: { card_number: number } | null;
  photos: { path: string; created_at: string }[] | null;
};

async function toReports(client: Client, rows: readonly ReportRow[], withMedia: boolean): Promise<FaultReport[]> {
  if (rows.length === 0) return [];
  const vehicleIds = [...new Set(rows.filter((row) => row.card_id === null).map((row) => row.vehicle_id))];
  const photoPaths = withMedia ? rows.flatMap((row) => [...(row.photos ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((photo) => photo.path)) : [];
  const voicePaths = withMedia ? rows.map((row) => row.voice_path).filter((path): path is string => path !== null) : [];
  const [names, photos, voices, cards] = await Promise.all([
    displayNames(client, [...new Set(rows.map((row) => row.reporter_id))]),
    signFiles(client, PHOTO_BUCKET, photoPaths, SIGNED_URL_SECONDS),
    signFiles(client, VOICE_BUCKET, voicePaths, SIGNED_URL_SECONDS),
    inChunks(vehicleIds, (chunk) => client.from("maintenance_cards").select("id,card_number,vehicle_id").in("vehicle_id", chunk).neq("stage", "closed").limit(1000)),
  ]);
  if (cards.error) throw new FaultStoreError("openCards", cards.error.code);
  const openCards = new Map(((cards.data ?? []) as { id: string; card_number: number; vehicle_id: string }[]).map((card) => [card.vehicle_id, { id: card.id, number: card.card_number }]));
  return rows.map((row) => ({
    id: row.id,
    vehicleId: row.vehicle_id,
    plate: row.vehicle?.plate_number ?? null,
    branchId: row.branch_id,
    branch: row.branch?.name ?? null,
    reportId: row.report_id,
    taskType: row.task?.task_type ?? null,
    taskTypeNames: row.task?.task_type_names ?? null,
    reporter: names.get(row.reporter_id)?.name ?? "—",
    categoryNames: row.category_names,
    level: row.level,
    description: row.description,
    voiceUrl: voices.urls.get(row.voice_path ?? "") ?? null,
    voiceGone: voices.gone.has(row.voice_path ?? ""),
    photoUrls: [...(row.photos ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((photo) => photos.urls.get(photo.path)).filter((url): url is string => Boolean(url)),
    photoCount: (row.photos ?? []).length,
    transferred: row.transferred,
    unassigned: row.supervisor_id === null,
    cardId: row.card_id,
    cardNumber: row.card?.card_number ?? null,
    openCard: row.card_id === null ? openCards.get(row.vehicle_id) ?? null : null,
    createdAt: row.created_at,
  }));
}

/** Reports without a maintenance card yet, in the Supervisor's scope (critical first, newest first), with their photos and recordings. */
export async function listOpenFaultReports(actor: Actor): Promise<FaultReport[]> {
  const client = createSupabaseAdminClient();
  const filter = scopeConditions(await loadScope(client, actor));
  if (filter === null) return [];
  let query = client.from("vehicle_fault_reports").select(`${REPORT_COLUMNS},${SCOPE_VEHICLE}`).is("card_id", null);
  if (filter !== "all") query = withScope(query, filter);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(OPEN_LIMIT);
  // Before migration 20261223140000 there are no reports.
  if (error && missingTable(error.code)) return [];
  if (error) throw new FaultStoreError("open", error.code);
  return sortFaultReports(await toReports(client, (data ?? []) as unknown as ReportRow[], true));
}

/** One report in the Supervisor's scope (open or handled), or null. */
export async function getFaultReport(actor: Actor, faultId: string): Promise<FaultReport | null> {
  const client = createSupabaseAdminClient();
  const filter = scopeConditions(await loadScope(client, actor));
  if (filter === null) return null;
  let query = client.from("vehicle_fault_reports").select(`${REPORT_COLUMNS},${SCOPE_VEHICLE}`).eq("id", faultId);
  if (filter !== "all") query = withScope(query, filter);
  const { data, error } = await query.maybeSingle();
  if (error) throw new FaultStoreError("get", error.code);
  return data ? (await toReports(client, [data as unknown as ReportRow], true))[0] : null;
}

/**
 * Records the maintenance card opened for a report: the card must be on the report's vehicle and in the
 * Supervisor's scope; a report already linked stays as it is.
 */
export async function linkFaultCard(actor: Actor, faultId: string, cardId: string): Promise<Result> {
  const client = createSupabaseAdminClient();
  const fault = await getFaultReport(actor, faultId);
  if (!fault) return { ok: false, error: "notFound" };
  if (fault.cardId) return { ok: false, error: "linked" };
  const { data: card, error } = await client.from("maintenance_cards").select("id,vehicle_id").eq("id", cardId).maybeSingle();
  if (error) throw new FaultStoreError("linkCard", error.code);
  if (!card || (card as { vehicle_id: string | null }).vehicle_id !== fault.vehicleId) return { ok: false, error: "wrongVehicle" };
  const updated = await client.from("vehicle_fault_reports").update({ card_id: cardId, linked_by: actor.id, linked_at: new Date().toISOString() })
    .eq("id", faultId).is("card_id", null).select("id");
  if (updated.error) throw new FaultStoreError("link", updated.error.code);
  return (updated.data ?? []).length > 0 ? { ok: true, value: undefined } : { ok: false, error: "linked" };
}

/** Whether a stored notification is the reader's own critical fault warning (its alarm may be acknowledged). */
export async function isOwnFaultAlarm(readerId: string, notificationId: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient().from("notifications").select("id")
    .eq("id", notificationId).eq("recipient_id", readerId).eq("entity_type", "vehicle_fault").eq("priority", "urgent").maybeSingle();
  if (error) throw new FaultStoreError("alarm", error.code);
  return data !== null;
}

/** The account's own report on a task: what a photo taken without a connection belongs to (its id was not known yet). */
export async function ownFaultOfTask(workerId: string, reportId: string): Promise<string | null> {
  const { data, error } = await createSupabaseAdminClient().from("vehicle_fault_reports").select("id").eq("report_id", reportId).eq("reporter_id", workerId).maybeSingle();
  if (error) throw new FaultStoreError("ofTask", error.code);
  return (data as { id: string } | null)?.id ?? null;
}
