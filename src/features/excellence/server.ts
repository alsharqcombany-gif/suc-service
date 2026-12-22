import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { serverBranchId } from "@/features/auth/session";
import { isBuiltinTaskType, type PhotoMinimums, type TaskType, type TaskTypeNames, type WorkStatus } from "@/features/work/model";
import { buildExcellenceBoard, riyadhMonthWindow, sortTaskTypeCards, type BranchWorker, type ExcellenceBoard, type RankingTask, type RatingError, type TaskTypeCard, type TaskTypeSettings } from "./model";
import { accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { loadTaskTypeImages, removeTaskTypeImageFile } from "./task-type-images";
import { DEFAULT_FAULT_ACTION, isFaultAction } from "@/features/faults/model";

/**
 * Task types and their ratings (`worker_task_types`) and the branch
 * excellence board. Server-only tables (migrations 20261209120000, 20261209140000). Callers authorize
 * `evaluations:manage` (ratings) or `excellence:view` (board, always for the
 * caller's own server-held branch).
 */

export class ExcellenceStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`excellence ${operation} failed (${code ?? "unknown"})`);
    this.name = "ExcellenceStoreError";
    this.code = code;
  }
}

export function reportExcellenceError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `excellence:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

// ── Tasks and Evaluations ───────────────────────────────────────────────────

type TypeRow = { key: TaskType; builtin: boolean; names: TaskTypeNames | null; rating: number | null; evaluated: boolean; hidden: boolean; min_photos_before: number; min_photos_after: number; allotted_minutes: number | null; branch_id: string | null; fault_action: string | null; created_at: string; updated_at: string };

/** `fault_action` (migration 20261223140000) is not applied yet: the column is unknown. */
const missingFaultAction = (code: string | undefined) => code === "42703" || code === "PGRST204";
const TYPE_COLUMNS = "key,builtin,names,rating,evaluated,hidden,min_photos_before,min_photos_after,allotted_minutes,branch_id,created_at,updated_at";

/** Every task type, built-in first, with its rating and visibility (`evaluations:manage`). */
export async function listTaskTypeCards(): Promise<TaskTypeCard[]> {
  const read = (columns: string) => createSupabaseAdminClient().from("worker_task_types").select(columns).limit(500);
  const [first, images] = await Promise.all([read(`${TYPE_COLUMNS},fault_action`), loadTaskTypeImages()]);
  // Before migration 20261223140000 every type continues its task on a fault report.
  const { data, error } = first.error && missingFaultAction(first.error.code) ? await read(TYPE_COLUMNS) : first;
  if (error) throw new ExcellenceStoreError("types", error.code);
  return sortTaskTypeCards((data ?? []) as unknown as TypeRow[], (row) => row.created_at)
    .map((row) => ({ key: row.key, builtin: row.builtin, names: row.names, rating: row.rating, evaluated: row.evaluated, hidden: row.hidden, minPhotos: { before: row.min_photos_before, after: row.min_photos_after }, allottedMinutes: row.allotted_minutes, branchId: row.branch_id, imageUrl: images.get(row.key) ?? null, faultAction: isFaultAction(row.fault_action) ? row.fault_action : DEFAULT_FAULT_ACTION, updatedAt: row.updated_at }));
}

/** A branch that no longer exists (FK) or a value the table refuses (CHECK). */
function settingsError(code: string | undefined): RatingError | null {
  if (code === "23503") return "invalidBranch";
  if (code === "23514") return "invalidTime";
  return null;
}

/**
 * Changes whether a type counts in evaluations, its allotted time and branch.
 * The time copied onto tasks already started keeps its value. The stored
 * 1–5 rating is no longer edited here (2026-12-19) and stays as it is.
 */
export async function saveTaskTypeSettings(adminId: string, taskType: TaskType, evaluated: boolean, settings: TaskTypeSettings): Promise<{ ok: true } | { ok: false; error: RatingError }> {
  const client = createSupabaseAdminClient();
  const update = (withFaultAction: boolean) => client.from("worker_task_types")
    .update({ evaluated, allotted_minutes: settings.allottedMinutes, branch_id: settings.branchId, ...(withFaultAction ? { fault_action: settings.faultAction } : {}), updated_by: adminId }).eq("key", taskType).select("key");
  let { data, error } = await update(true);
  // Before migration 20261223140000 only "continue" can be kept (it is what every type does then).
  if (error && missingFaultAction(error.code) && settings.faultAction === "continue") ({ data, error } = await update(false));
  if (error) {
    const known = settingsError(error.code);
    if (known) return { ok: false, error: known };
    throw new ExcellenceStoreError("saveRating", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/**
 * Changes the four names and the photo minimums of a type added by the Admin.
 * Tasks already started keep the names and minimums they started with.
 */
export async function updateAddedTaskType(adminId: string, taskType: TaskType, names: TaskTypeNames, photos: PhotoMinimums): Promise<{ ok: true } | { ok: false; error: RatingError }> {
  if (isBuiltinTaskType(taskType)) return { ok: false, error: "builtin" };
  const { data, error } = await createSupabaseAdminClient().from("worker_task_types")
    .update({ names, min_photos_before: photos.before, min_photos_after: photos.after, updated_by: adminId }).eq("key", taskType).eq("builtin", false).select("key");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "invalidNames" };
    throw new ExcellenceStoreError("rename", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Adds a task type that Workers can choose right away. */
export async function createTaskType(adminId: string, names: TaskTypeNames, evaluated: boolean, photos: PhotoMinimums, settings: TaskTypeSettings): Promise<{ ok: true; key: TaskType } | { ok: false; error: RatingError }> {
  const key = `custom_${randomUUID().replaceAll("-", "")}`;
  const insert = (withFaultAction: boolean) => createSupabaseAdminClient().from("worker_task_types")
    .insert({
      key, builtin: false, names, evaluated, hidden: false, min_photos_before: photos.before, min_photos_after: photos.after,
      allotted_minutes: settings.allottedMinutes, branch_id: settings.branchId, ...(withFaultAction ? { fault_action: settings.faultAction } : {}), created_by: adminId, updated_by: adminId,
    });
  let { error } = await insert(true);
  // Before migration 20261223140000 only "continue" can be kept (it is what every type does then).
  if (error && missingFaultAction(error.code) && settings.faultAction === "continue") ({ error } = await insert(false));
  if (error) {
    if (error.code === "23503") return { ok: false, error: "invalidBranch" };
    if (error.code === "23514") return { ok: false, error: "invalidNames" };
    throw new ExcellenceStoreError("createType", error.code);
  }
  return { ok: true, key };
}

/** Hides a type from Workers or shows it again; past tasks keep their type. */
export async function setTaskTypeHidden(adminId: string, taskType: TaskType, hidden: boolean): Promise<{ ok: true } | { ok: false; error: RatingError }> {
  const { data, error } = await createSupabaseAdminClient().from("worker_task_types").update({ hidden, updated_by: adminId }).eq("key", taskType).select("key");
  if (error) throw new ExcellenceStoreError("hideType", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Deletes a type added by the Admin that no task uses (the database refuses otherwise). */
export async function deleteTaskType(taskType: TaskType): Promise<{ ok: true } | { ok: false; error: RatingError }> {
  if (isBuiltinTaskType(taskType)) return { ok: false, error: "builtin" };
  const { data, error } = await createSupabaseAdminClient().from("worker_task_types").delete().eq("key", taskType).eq("builtin", false).select("*");
  if (error) {
    if (error.code === "23503") return { ok: false, error: "inUse" };
    throw new ExcellenceStoreError("deleteType", error.code);
  }
  const deleted = (data as { image_path?: string | null }[] | null)?.[0];
  if (!deleted) return { ok: false, error: "notFound" };
  if (deleted.image_path) await removeTaskTypeImageFile(deleted.image_path);
  return { ok: true };
}

// ── Branch board ────────────────────────────────────────────────────────────

type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

function nameOf(user: AuthUser): string {
  return accountLabel(user);
}

/** Every account with a role, with its server-held branch (null when none is set). Reads every account through the slim directory. */
export async function listRoleAccounts(): Promise<(BranchWorker & { role: string; branchId: string | null })[]> {
  const users = await loadAccounts(createSupabaseAdminClient()).catch((error: { code?: string }) => { throw new ExcellenceStoreError("users", error.code); });
  return (users as AuthUser[]).flatMap((user) => {
    const role = resolveRoleFromAppMetadata(user.app_metadata);
    return role ? [{ id: user.id, name: nameOf(user), avatarUrl: avatarUrlOf(user), role, branchId: serverBranchId(user.app_metadata) }] : [];
  });
}

/** Worker accounts whose server-held branch is `branchId`. */
export async function listBranchWorkers(branchId: string): Promise<BranchWorker[]> {
  return (await listRoleAccounts()).filter((account) => account.role === "worker" && account.branchId === branchId).map(({ id, name, avatarUrl }) => ({ id, name, avatarUrl }));
}

const PAGE = 1000;
/** Safety bound on one branch's finished tasks in a month. */
const MAX_MONTH_TASKS = 100_000;

export type BranchExcellence = Readonly<{ branchName: string | null; board: ExcellenceBoard; updatedAt: number }>;

/**
 * The board of one branch: its Workers, their tasks finished this month
 * (Riyadh) and their tasks in progress. Only that branch's Workers are read.
 */
export async function loadBranchExcellence(branchId: string, now: number, locale: string): Promise<BranchExcellence> {
  const client = createSupabaseAdminClient();
  const [workers, branch] = await Promise.all([
    listBranchWorkers(branchId),
    client.from("branches").select("name").eq("id", branchId).maybeSingle(),
  ]);
  if (branch.error) throw new ExcellenceStoreError("branch", branch.error.code);
  const branchName = (branch.data as { name: string } | null)?.name ?? null;
  if (workers.length === 0) return { branchName, board: { daily: [], topMonthly: [] }, updatedAt: now };

  const ids = workers.map((worker) => worker.id);
  const month = riyadhMonthWindow(now);
  type Row = { worker_id: string; status: WorkStatus; completed_at: string | null; rating: number | null };
  // Read in pages: the API returns at most 1000 rows per request.
  const finishedRows: Row[] = [];
  for (let from = 0; from < MAX_MONTH_TASKS; from += PAGE) {
    const page = await client.from("worker_work_reports").select("worker_id,status,completed_at,rating").in("worker_id", ids)
      .in("status", ["pending", "approved", "rejected", "recorded"])
      .gte("completed_at", new Date(month.start).toISOString()).lt("completed_at", new Date(month.end).toISOString())
      .order("id").range(from, from + PAGE - 1);
    if (page.error) throw new ExcellenceStoreError("finished", page.error.code);
    finishedRows.push(...((page.data ?? []) as Row[]));
    if ((page.data ?? []).length < PAGE) break;
  }
  // At most one task in progress per Worker (unique index).
  const active = await client.from("worker_work_reports").select("worker_id,status,completed_at,rating").in("worker_id", ids).eq("status", "in_progress").limit(PAGE);
  if (active.error) throw new ExcellenceStoreError("active", active.error.code);
  // Car Wash tasks count for the branch's Workers who took part (user decision 2026-12-19, migration 20261219140000).
  type Credited = Row & { participant_ids: string[] };
  const creditedRows: Credited[] = [];
  for (let from = 0; from < MAX_MONTH_TASKS; from += PAGE) {
    const page = await client.from("worker_work_reports").select("worker_id,status,completed_at,rating,participant_ids").eq("credit_participants", true).overlaps("participant_ids", ids)
      .or(`status.eq.in_progress,and(status.in.(pending,approved,rejected,recorded),completed_at.gte.${new Date(month.start).toISOString()},completed_at.lt.${new Date(month.end).toISOString()})`)
      .order("id").range(from, from + PAGE - 1);
    if (page.error) throw new ExcellenceStoreError("credited", page.error.code);
    creditedRows.push(...((page.data ?? []) as Credited[]));
    if ((page.data ?? []).length < PAGE) break;
  }
  const members = new Set(ids);
  const credited: Row[] = creditedRows.flatMap((row) => row.participant_ids.filter((id) => members.has(id)).map((id) => ({ ...row, worker_id: id })));
  const tasks: RankingTask[] = [...finishedRows, ...((active.data ?? []) as Row[]), ...credited]
    .map((row) => ({ workerId: row.worker_id, status: row.status, completedAt: row.completed_at, rating: row.rating }));
  return { branchName, board: buildExcellenceBoard({ workers, tasks, now, locale }), updatedAt: now };
}
