import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { TaskType } from "@/features/work/model";
import { listBranchChoices } from "@/features/work/server";
import {
  buildEvaluationResults, buildWorkerGroupResults, EVALUATIONS_MAX, followupInputs, monthlyParts, parseCriteria, type FollowupInputs, type BranchEvaluation, type BranchResult, type EvaluationAggregate,
  type EvaluationConfig, type EvaluationScope, type GroupWorkerResult, type EvaluationError, type EvaluationPeriod, type EvaluationWindow, type StarPenalties, type StarValues, type TaskBucket,
} from "./evaluation";
import { readAll } from "@/lib/supabase/read-all";
import { unpackBuckets } from "./buckets";
import { ExcellenceStoreError, listRoleAccounts } from "./server";

/**
 * Branch evaluation (التقييم) storage: `branch_evaluations`, the star values
 * (`worker_task_types.evaluation_stars`) and
 * the period's task buckets (`evaluation_task_buckets`). Server-only tables
 * (migration 20261217150000). Callers authorize `evaluations:manage`.
 */

type Result = { ok: true } | { ok: false; error: EvaluationError };

// ── Star values ─────────────────────────────────────────────────────────────

/** Star values of every task type (keyed by type); null = not set. */
export async function loadStarValues(): Promise<StarValues> {
  const types = await createSupabaseAdminClient().from("worker_task_types").select("key,evaluation_stars").limit(500);
  if (types.error) throw new ExcellenceStoreError("typeStars", types.error.code);
  return {
    types: Object.fromEntries(((types.data ?? []) as { key: TaskType; evaluation_stars: number | string | null }[])
      .map((row) => [row.key, row.evaluation_stars === null ? null : Number(row.evaluation_stars)])),
  };
}

/** Saves the given type values in one transaction; tasks already approved keep theirs. */
export async function saveStarValues(adminId: string, values: StarValues): Promise<Result> {
  const { error } = await createSupabaseAdminClient().rpc("set_evaluation_stars", { p_types: values.types, p_admin: adminId });
  if (error) {
    if (error.code === "23503") return { ok: false, error: "invalidTaskType" };
    if (error.code === "23514") return { ok: false, error: "invalidStars" };
    throw new ExcellenceStoreError("saveStars", error.code);
  }
  return { ok: true };
}

// ── Evaluations ─────────────────────────────────────────────────────────────

type EvaluationRow = {
  id: string; name: string; scope: EvaluationScope | null; branch_ids: string[] | null; worker_ids: string[] | null; period: EvaluationPeriod; period_start: string | null; period_end: string | null;
  aggregate: EvaluationAggregate; criteria: unknown; active: boolean; created_at: string; updated_at: string;
};
const EVALUATION_COLUMNS = "id,name,scope,branch_ids,worker_ids,period,period_start,period_end,aggregate,criteria,active,created_at,updated_at";

function toEvaluation(row: EvaluationRow): BranchEvaluation | null {
  const criteria = parseCriteria(row.criteria);
  if (!criteria.ok) {
    console.error(JSON.stringify({ level: "error", source: "excellence:evaluation", message: "stored criteria invalid", id: row.id, error: criteria.error }));
    return null;
  }
  return {
    id: row.id, name: row.name, scope: row.scope ?? "branches", branchIds: row.branch_ids ?? [], workerIds: row.worker_ids ?? [], period: row.period, periodStart: row.period_start, periodEnd: row.period_end,
    aggregate: row.aggregate, criteria: criteria.value, active: row.active, updatedAt: row.updated_at,
  };
}

/** Every evaluation, oldest first. */
export async function listEvaluations(): Promise<BranchEvaluation[]> {
  const { data, error } = await createSupabaseAdminClient().from("branch_evaluations").select(EVALUATION_COLUMNS).order("created_at").order("id").limit(EVALUATIONS_MAX);
  if (error) throw new ExcellenceStoreError("evaluations", error.code);
  return ((data ?? []) as EvaluationRow[]).flatMap((row) => toEvaluation(row) ?? []);
}

export async function getEvaluation(id: string): Promise<BranchEvaluation | null> {
  const { data, error } = await createSupabaseAdminClient().from("branch_evaluations").select(EVALUATION_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new ExcellenceStoreError("evaluation", error.code);
  return data ? toEvaluation(data as EvaluationRow) : null;
}

function columns(config: EvaluationConfig) {
  return {
    name: config.name, scope: config.scope, branch_ids: config.branchIds, worker_ids: config.workerIds,
    // Kept for the app version before scopes (it reads one branch or every branch).
    branch_id: config.scope === "branches" && config.branchIds.length === 1 ? config.branchIds[0] : null,
    period: config.period, period_start: config.periodStart, period_end: config.periodEnd,
    aggregate: config.aggregate, criteria: config.criteria,
  };
}

function writeError(code: string | undefined): EvaluationError | null {
  if (code === "23503") return "invalidBranch";
  if (code === "23514") return "invalidCriteria";
  return null;
}

/** The people an evaluation scores. */
const roleOf = (scope: EvaluationScope) => (scope === "drivers" ? "driver" : "worker");

/**
 * The chosen branches must exist and the chosen people must be Worker (or Driver)
 * accounts (arrays carry no foreign keys). An evaluation already naming a
 * branch or Worker that was removed later still loads; that entry is skipped.
 */
async function checkScope(config: EvaluationConfig): Promise<Result> {
  if (config.branchIds.length > 0) {
    const known = new Set((await listBranchChoices()).map((branch) => branch.id));
    if (config.branchIds.some((id) => !known.has(id))) return { ok: false, error: "invalidBranch" };
  }
  if (config.workerIds.length > 0) {
    const known = new Set((await listRoleAccounts()).filter((account) => account.role === roleOf(config.scope)).map((account) => account.id));
    if (config.workerIds.some((id) => !known.has(id))) return { ok: false, error: "invalidWorkers" };
  }
  return { ok: true };
}

export async function createEvaluation(adminId: string, config: EvaluationConfig): Promise<Result> {
  const scope = await checkScope(config);
  if (!scope.ok) return scope;
  const client = createSupabaseAdminClient();
  const { count, error: countError } = await client.from("branch_evaluations").select("id", { count: "exact", head: true });
  if (countError) throw new ExcellenceStoreError("countEvaluations", countError.code);
  if ((count ?? 0) >= EVALUATIONS_MAX) return { ok: false, error: "tooMany" };
  const { data, error } = await client.from("branch_evaluations").insert({ ...columns(config), active: true, created_by: adminId, updated_by: adminId }).select("id").single();
  if (error) {
    const known = writeError(error.code);
    if (known) return { ok: false, error: known };
    throw new ExcellenceStoreError("createEvaluation", error.code);
  }
  // Creates at the same moment can all pass the count above; past the limit an evaluation would be stored but never listed.
  const { count: stored, error: recountError } = await client.from("branch_evaluations").select("id", { count: "exact", head: true });
  if (recountError) throw new ExcellenceStoreError("countEvaluations", recountError.code);
  if ((stored ?? 0) <= EVALUATIONS_MAX) return { ok: true };
  await deleteEvaluation((data as { id: string }).id);
  return { ok: false, error: "tooMany" };
}

export async function updateEvaluation(adminId: string, id: string, config: EvaluationConfig): Promise<Result> {
  const scope = await checkScope(config);
  if (!scope.ok) return scope;
  const { data, error } = await createSupabaseAdminClient().from("branch_evaluations").update({ ...columns(config), updated_by: adminId }).eq("id", id).select("id");
  if (error) {
    const known = writeError(error.code);
    if (known) return { ok: false, error: known };
    throw new ExcellenceStoreError("updateEvaluation", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

export async function setEvaluationActive(adminId: string, id: string, active: boolean): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("branch_evaluations").update({ active, updated_by: adminId }).eq("id", id).select("id");
  if (error) throw new ExcellenceStoreError("activateEvaluation", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Deletes the configuration only; tasks and the stars they received are untouched. */
export async function deleteEvaluation(id: string): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("branch_evaluations").delete().eq("id", id).select("id");
  if (error) throw new ExcellenceStoreError("deleteEvaluation", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

// ── Results ─────────────────────────────────────────────────────────────────

/** Safety bound on buckets read for one period (each bucket groups many tasks). */
const MAX_BUCKETS = 400_000;

type BucketRow = { worker_id: string; day: string; task_type: TaskType | null; status: TaskBucket["status"]; rating: number | null; followup_rating: number | null; followup_stars: number | null; on_time: boolean | null; tasks: number; stars: number | string; starred: number };

/** Months read at the same time (an annual evaluation has twelve). */
const PARALLEL_MONTHS = 3;

/**
 * Finished tasks of every Worker in the window, grouped. Read month by month, each month in one request
 * (`evaluation_task_buckets_packed`, migration 20261224190000); in pages of 1000 rows where that is not applied yet.
 * Past the safety bound the results are refused: a silent cut would show wrong totals and ranks.
 */
async function loadBuckets(window: EvaluationWindow): Promise<TaskBucket[]> {
  const client = createSupabaseAdminClient();
  const parts = monthlyParts(window);
  const months: TaskBucket[][] = [];
  for (let at = 0; at < parts.length; at += PARALLEL_MONTHS) {
    months.push(...await Promise.all(parts.slice(at, at + PARALLEL_MONTHS).map(async ({ start, end }) => {
      const month = { p_from: new Date(start).toISOString(), p_to: new Date(end).toISOString() };
      const packed = await client.rpc("evaluation_task_buckets_packed", month);
      if (!packed.error) return unpackBuckets(packed.data);
      if (packed.error.code !== "PGRST202") throw new ExcellenceStoreError("buckets", packed.error.code);
      const { data, error } = await readAll((from, to) => client.rpc("evaluation_task_buckets", month).range(from, to), { max: MAX_BUCKETS });
      if (error) throw new ExcellenceStoreError("buckets", error.code);
      return (data as BucketRow[]).map((row): TaskBucket => ({
        workerId: row.worker_id, day: row.day, taskType: row.task_type, status: row.status, rating: row.rating, followupRating: row.followup_rating, followupStars: row.followup_stars ?? null, onTime: row.on_time,
        tasks: row.tasks, stars: Number(row.stars), starred: row.starred,
      }));
    })));
    if (months.reduce((total, month) => total + month.length, 0) >= MAX_BUCKETS) throw new ExcellenceStoreError("buckets", "tooManyBuckets");
  }
  return months.flat();
}

/** What Drivers finished in the window (`evaluation_driver_buckets`), as approved work: nobody reviews it. */
async function loadDriverBuckets(window: EvaluationWindow): Promise<TaskBucket[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await readAll((from, to) => client.rpc("evaluation_driver_buckets", { p_from: new Date(window.start).toISOString(), p_to: new Date(window.end).toISOString() }).range(from, to));
  if (error) throw new ExcellenceStoreError("driverBuckets", error.code);
  return ((data ?? []) as { driver_id: string; day: string; task_type: TaskType | null; on_time: boolean | null; tasks: number }[]).map((row) => ({
    workerId: row.driver_id, day: row.day, taskType: row.task_type, status: "approved", rating: null, followupRating: null, followupStars: null, onTime: row.on_time, tasks: row.tasks, stars: 0, starred: 0,
  }));
}

/** Stars taken off in the window for tasks not accepted in time (`assigned_task_offers`, migration 20261220150000), by person. */
async function loadPenalties(window: EvaluationWindow): Promise<StarPenalties> {
  const client = createSupabaseAdminClient();
  const { data, error } = await readAll((from, to) => client.from("assigned_task_offers").select("user_id,penalty_stars").gt("penalty_stars", 0)
    .gte("resolved_at", new Date(window.start).toISOString()).lt("resolved_at", new Date(window.end).toISOString()).order("id").range(from, to));
  if (error) throw new ExcellenceStoreError("penalties", error.code);
  const penalties = new Map<string, number>();
  for (const row of (data ?? []) as { user_id: string; penalty_stars: number }[]) penalties.set(row.user_id, (penalties.get(row.user_id) ?? 0) + row.penalty_stars);
  return penalties;
}

export type EvaluationOutcome = Readonly<{ branches: BranchResult[]; workers: GroupWorkerResult[] }>;

/** One period's scores: every branch covered (scope "branches") or the chosen Workers or Drivers ranked together. */
export async function loadEvaluationResults(evaluation: BranchEvaluation, window: EvaluationWindow, locale: string): Promise<EvaluationOutcome> {
  const [branches, accounts, buckets, penalties] = await Promise.all([listBranchChoices(), listRoleAccounts(), evaluation.scope === "drivers" ? loadDriverBuckets(window) : loadBuckets(window), loadPenalties(window)]);
  const workers = accounts.filter((account) => account.role === roleOf(evaluation.scope)).map(({ id, name, branchId }) => ({ id, name, branchId }));
  return evaluation.scope !== "branches"
    ? { branches: [], workers: buildWorkerGroupResults({ evaluation, branches, workers, buckets, penalties, locale }) }
    : { branches: buildEvaluationResults({ evaluation, branches, workers, buckets, penalties, locale }), workers: [] };
}

/**
 * What Follow-up must give each task when approving it (points, stars, both
 * or neither), from the active evaluations covering the task's credited
 * Workers in their current server-held branch. Keys: report ids.
 */
export async function loadFollowupInputs(credited: ReadonlyMap<string, readonly string[]>): Promise<Map<string, FollowupInputs>> {
  if (credited.size === 0) return new Map();
  const [evaluations, accounts] = await Promise.all([listEvaluations(), listRoleAccounts()]);
  const branchOf = new Map(accounts.filter((account) => account.role === "worker").map((account) => [account.id, account.branchId]));
  return new Map([...credited].map(([reportId, ids]) => [
    reportId,
    followupInputs(evaluations, ids.filter((id) => branchOf.has(id)).map((id) => ({ id, branchId: branchOf.get(id) ?? null }))),
  ]));
}

export type EvaluationWorkerChoice = Readonly<{ id: string; name: string; branchId: string | null; role: "worker" | "driver" }>;

/** Every Worker and Driver account, by name, for the pickers. */
export async function listEvaluationWorkerChoices(locale: string): Promise<EvaluationWorkerChoice[]> {
  return (await listRoleAccounts())
    .flatMap(({ id, name, branchId, role }) => (role === "worker" || role === "driver" ? [{ id, name, branchId, role } as const] : []))
    .sort((a, b) => a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id));
}
