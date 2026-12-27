import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { serverBranchId } from "@/features/auth/session";
import { isBuiltinTaskType, type PhotoMinimums, type ReadingRule, type TaskType, type TaskTypeNames, type WorkStatus } from "@/features/work/model";
import { buildExcellenceBoard, riyadhMonthWindow, sortTaskTypeCards, type BranchWorker, type ExcellenceBoard, type RankingTask, type RatingError, type TaskTypeCard, type TaskTypeSettings } from "./model";
import { readAll } from "@/lib/supabase/read-all";
import { accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { loadTaskTypeImages, removeTaskTypeImageFile } from "./task-type-images";
import { DEFAULT_FAULT_ACTION, isFaultAction } from "@/features/faults/model";

/**
 * Task types and their ratings (`worker_task_types`) and the branch
 * excellence board. Server-only tables (migrations 20261209120000, 20261209140000). Callers authorize
 * `evaluations:manage` (ratings), `excellence:view` (board, always for the caller's own
 * server-held branch) or `excellence:view-all` (Admin: any branch, or every branch).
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

type TypeRow = { key: TaskType; builtin: boolean; names: TaskTypeNames | null; rating: number | null; evaluated: boolean; hidden: boolean; min_photos_before: number; min_photos_after: number; allotted_minutes: number | null; branch_id: string | null; fault_action: string | null; readings?: ReadingRule; created_at: string; updated_at: string };

/** `fault_action` (migration 20261223140000) or `readings` (20261227190000) is not applied yet: the column is unknown. */
const missingColumn = (code: string | undefined) => code === "42703" || code === "PGRST204";
const TYPE_COLUMNS = "key,builtin,names,rating,evaluated,hidden,min_photos_before,min_photos_after,allotted_minutes,branch_id,created_at,updated_at";

/** Every task type, built-in first, with its rating and visibility (`evaluations:manage`). */
export async function listTaskTypeCards(): Promise<TaskTypeCard[]> {
  const read = (columns: string) => createSupabaseAdminClient().from("worker_task_types").select(columns).limit(500);
  const [first, images] = await Promise.all([read(`${TYPE_COLUMNS},fault_action,readings`), loadTaskTypeImages()]);
  let { data, error } = first;
  // Before migration 20261227190000 no type asks for readings; before 20261223140000 every type continues its task on a fault report.
  if (error && missingColumn(error.code)) ({ data, error } = await read(`${TYPE_COLUMNS},fault_action`));
  if (error && missingColumn(error.code)) ({ data, error } = await read(TYPE_COLUMNS));
  if (error) throw new ExcellenceStoreError("types", error.code);
  return sortTaskTypeCards((data ?? []) as unknown as TypeRow[], (row) => row.created_at)
    .map((row) => ({ key: row.key, builtin: row.builtin, names: row.names, rating: row.rating, evaluated: row.evaluated, hidden: row.hidden, minPhotos: { before: row.min_photos_before, after: row.min_photos_after }, allottedMinutes: row.allotted_minutes, branchId: row.branch_id, imageUrl: images.get(row.key) ?? null, faultAction: isFaultAction(row.fault_action) ? row.fault_action : DEFAULT_FAULT_ACTION, readings: row.readings ?? {}, updatedAt: row.updated_at }));
}

/** A branch that no longer exists (FK) or a value the table refuses (CHECK). */
function settingsError(code: string | undefined): RatingError | null {
  if (code === "23503") return "invalidBranch";
  if (code === "23514") return "invalidTime";
  return null;
}

/**
 * Writes the settings kept in columns of later migrations. While one is not applied, a write without it is
 * tried, but only when its setting is the default (what every type does then), so a choice is never lost silently.
 */
async function writeSettings<T extends { error: { code?: string } | null }>(settings: TaskTypeSettings, write: (columns: Record<string, unknown>) => PromiseLike<T>): Promise<T> {
  const readings = { readings: settings.readings };
  const fault = { fault_action: settings.faultAction };
  let result = await write({ ...fault, ...readings });
  if (result.error && missingColumn(result.error.code) && Object.keys(settings.readings).length === 0) {
    result = await write(fault);
    if (result.error && missingColumn(result.error.code) && settings.faultAction === DEFAULT_FAULT_ACTION) result = await write({});
  }
  return result;
}

/**
 * Changes whether a type counts in evaluations, its allotted time, branch and readings.
 * The time copied onto tasks already started keeps its value. The stored
 * 1–5 rating is no longer edited here (2026-12-19) and stays as it is.
 */
export async function saveTaskTypeSettings(adminId: string, taskType: TaskType, evaluated: boolean, settings: TaskTypeSettings): Promise<{ ok: true } | { ok: false; error: RatingError }> {
  const client = createSupabaseAdminClient();
  const { data, error } = await writeSettings(settings, (columns) => client.from("worker_task_types")
    .update({ evaluated, allotted_minutes: settings.allottedMinutes, branch_id: settings.branchId, ...columns, updated_by: adminId }).eq("key", taskType).select("key"));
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
  const { error } = await writeSettings(settings, (columns) => createSupabaseAdminClient().from("worker_task_types")
    .insert({
      key, builtin: false, names, evaluated, hidden: false, min_photos_before: photos.before, min_photos_after: photos.after,
      allotted_minutes: settings.allottedMinutes, branch_id: settings.branchId, ...columns, created_by: adminId, updated_by: adminId,
    }));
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

const PAGE = 1000;
/** Safety bound on the finished tasks in a month. */
const MAX_MONTH_TASKS = 100_000;

export type BranchExcellence = Readonly<{ branchName: string | null; board: ExcellenceBoard; updatedAt: number }>;

/**
 * The board of one branch, or of every branch together (`branchId` null, Admin only): its Workers,
 * their tasks finished this month (Riyadh) and their tasks in progress. For one branch only that
 * branch's Workers are read.
 */
export async function loadBranchExcellence(branchId: string | null, now: number, locale: string): Promise<BranchExcellence> {
  const client = createSupabaseAdminClient();
  const branchQuery = client.from("branches").select("id,name");
  const [accounts, branches] = await Promise.all([listRoleAccounts(), branchId ? branchQuery.eq("id", branchId) : branchQuery.order("id").limit(PAGE)]);
  if (branches.error) throw new ExcellenceStoreError("branch", branches.error.code);
  const names = new Map(((branches.data ?? []) as { id: string; name: string }[]).map((branch) => [branch.id, branch.name]));
  const branchName = branchId ? names.get(branchId) ?? null : null;
  const workers: BranchWorker[] = accounts
    .filter((account) => account.role === "worker" && (branchId ? account.branchId === branchId : account.branchId !== null && names.has(account.branchId)))
    .map((account) => ({ id: account.id, name: account.name, avatarUrl: account.avatarUrl, ...(branchId ? {} : { branchName: names.get(account.branchId!) }) }));
  if (workers.length === 0) return { branchName, board: { daily: [], topMonthly: [] }, updatedAt: now };

  const ids = workers.map((worker) => worker.id);
  const month = riyadhMonthWindow(now);
  type Row = { worker_id: string; status: WorkStatus; completed_at: string | null; rating: number | null };
  type Credited = Row & { participant_ids: string[] };
  const finishedIn = `and(status.in.(pending,approved,rejected,recorded),completed_at.gte.${new Date(month.start).toISOString()},completed_at.lt.${new Date(month.end).toISOString()})`;
  const [own, creditedRows] = await Promise.all([
    // Every branch: not filtered by Worker (the list would not fit in a request); the board keeps only its Workers.
    readAll<Row>((from, to) => {
      const query = client.from("worker_work_reports").select("worker_id,status,completed_at,rating").or(`status.eq.in_progress,${finishedIn}`);
      return (branchId ? query.in("worker_id", ids) : query).order("id").range(from, to);
    }, { max: MAX_MONTH_TASKS }),
    // Car Wash tasks count for the branch's Workers who took part (user decision 2026-12-19, migration 20261219140000).
    readAll<Credited>((from, to) => {
      const query = client.from("worker_work_reports").select("worker_id,status,completed_at,rating,participant_ids").eq("credit_participants", true).or(`status.eq.in_progress,${finishedIn}`);
      return (branchId ? query.overlaps("participant_ids", ids) : query).order("id").range(from, to);
    }, { max: MAX_MONTH_TASKS }),
  ]);
  if (own.error) throw new ExcellenceStoreError("tasks", own.error.code);
  if (creditedRows.error) throw new ExcellenceStoreError("credited", creditedRows.error.code);
  const members = new Set(ids);
  const credited: Row[] = creditedRows.data.flatMap((row) => row.participant_ids.filter((id) => members.has(id)).map((id) => ({ ...row, worker_id: id })));
  const tasks: RankingTask[] = [...own.data, ...credited]
    .map((row) => ({ workerId: row.worker_id, status: row.status, completedAt: row.completed_at, rating: row.rating }));
  return { branchName, board: buildExcellenceBoard({ workers, tasks, now, locale }), updatedAt: now };
}
