import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { DIFFICULTIES, type Difficulty, type TaskType } from "@/features/work/model";
import { listBranchChoices } from "@/features/work/server";
import {
  buildEvaluationResults, EVALUATIONS_MAX, parseCriteria, type BranchEvaluation, type BranchResult, type EvaluationAggregate,
  type EvaluationConfig, type EvaluationError, type EvaluationPeriod, type EvaluationWindow, type StarValues, type TaskBucket,
} from "./evaluation";
import { ExcellenceStoreError, listRoleAccounts } from "./server";

/**
 * Branch evaluation (التقييم) storage: `branch_evaluations`, the star values
 * (`worker_task_types.evaluation_stars`, `evaluation_difficulty_stars`) and
 * the period's task buckets (`evaluation_task_buckets`). Server-only tables
 * (migration 20261217150000). Callers authorize `evaluations:manage`.
 */

type Result = { ok: true } | { ok: false; error: EvaluationError };

// ── Star values ─────────────────────────────────────────────────────────────

/** Star values of every task type (keyed by type) and difficulty; null = not set. */
export async function loadStarValues(): Promise<StarValues> {
  const client = createSupabaseAdminClient();
  const [types, difficulties] = await Promise.all([
    client.from("worker_task_types").select("key,evaluation_stars").limit(500),
    client.from("evaluation_difficulty_stars").select("difficulty,stars").limit(10),
  ]);
  if (types.error) throw new ExcellenceStoreError("typeStars", types.error.code);
  if (difficulties.error) throw new ExcellenceStoreError("difficultyStars", difficulties.error.code);
  const stored = new Map(((difficulties.data ?? []) as { difficulty: Difficulty; stars: number | string }[]).map((row) => [row.difficulty, Number(row.stars)]));
  return {
    types: Object.fromEntries(((types.data ?? []) as { key: TaskType; evaluation_stars: number | string | null }[])
      .map((row) => [row.key, row.evaluation_stars === null ? null : Number(row.evaluation_stars)])),
    difficulties: Object.fromEntries(DIFFICULTIES.map((difficulty) => [difficulty, stored.get(difficulty) ?? null])) as Record<Difficulty, number | null>,
  };
}

/** Saves the given type values and every difficulty value in one transaction; tasks already approved keep theirs. */
export async function saveStarValues(adminId: string, values: StarValues): Promise<Result> {
  const { error } = await createSupabaseAdminClient().rpc("set_evaluation_stars", { p_types: values.types, p_difficulties: values.difficulties, p_admin: adminId });
  if (error) {
    if (error.code === "23503") return { ok: false, error: "invalidTaskType" };
    if (error.code === "23514") return { ok: false, error: "invalidStars" };
    throw new ExcellenceStoreError("saveStars", error.code);
  }
  return { ok: true };
}

// ── Evaluations ─────────────────────────────────────────────────────────────

type EvaluationRow = {
  id: string; name: string; branch_id: string | null; period: EvaluationPeriod; period_start: string | null; period_end: string | null;
  aggregate: EvaluationAggregate; criteria: unknown; active: boolean; created_at: string; updated_at: string;
};
const EVALUATION_COLUMNS = "id,name,branch_id,period,period_start,period_end,aggregate,criteria,active,created_at,updated_at";

function toEvaluation(row: EvaluationRow): BranchEvaluation | null {
  const criteria = parseCriteria(row.criteria);
  if (!criteria.ok) {
    console.error(JSON.stringify({ level: "error", source: "excellence:evaluation", message: "stored criteria invalid", id: row.id, error: criteria.error }));
    return null;
  }
  return {
    id: row.id, name: row.name, branchId: row.branch_id, period: row.period, periodStart: row.period_start, periodEnd: row.period_end,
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
    name: config.name, branch_id: config.branchId, period: config.period, period_start: config.periodStart, period_end: config.periodEnd,
    aggregate: config.aggregate, criteria: config.criteria,
  };
}

function writeError(code: string | undefined): EvaluationError | null {
  if (code === "23503") return "invalidBranch";
  if (code === "23514") return "invalidCriteria";
  return null;
}

export async function createEvaluation(adminId: string, config: EvaluationConfig): Promise<Result> {
  const client = createSupabaseAdminClient();
  const { count, error: countError } = await client.from("branch_evaluations").select("id", { count: "exact", head: true });
  if (countError) throw new ExcellenceStoreError("countEvaluations", countError.code);
  if ((count ?? 0) >= EVALUATIONS_MAX) return { ok: false, error: "tooMany" };
  const { error } = await client.from("branch_evaluations").insert({ ...columns(config), active: true, created_by: adminId, updated_by: adminId });
  if (error) {
    const known = writeError(error.code);
    if (known) return { ok: false, error: known };
    throw new ExcellenceStoreError("createEvaluation", error.code);
  }
  return { ok: true };
}

export async function updateEvaluation(adminId: string, id: string, config: EvaluationConfig): Promise<Result> {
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

const PAGE = 1000;
/** Safety bound on buckets read for one period (each bucket groups many tasks). */
const MAX_BUCKETS = 200_000;

type BucketRow = { worker_id: string; task_type: TaskType | null; status: TaskBucket["status"]; rating: number | null; on_time: boolean | null; tasks: number; stars: number | string; starred: number };

/** Finished tasks of every Worker in the window, grouped (read in pages: the API returns at most 1000 rows per request). */
async function loadBuckets(window: EvaluationWindow): Promise<TaskBucket[]> {
  const client = createSupabaseAdminClient();
  const buckets: TaskBucket[] = [];
  for (let from = 0; from < MAX_BUCKETS; from += PAGE) {
    const page = await client.rpc("evaluation_task_buckets", { p_from: new Date(window.start).toISOString(), p_to: new Date(window.end).toISOString() }).range(from, from + PAGE - 1);
    if (page.error) throw new ExcellenceStoreError("buckets", page.error.code);
    const rows = (page.data ?? []) as BucketRow[];
    buckets.push(...rows.map((row) => ({
      workerId: row.worker_id, taskType: row.task_type, status: row.status, rating: row.rating, onTime: row.on_time,
      tasks: row.tasks, stars: Number(row.stars), starred: row.starred,
    })));
    if (rows.length < PAGE) break;
  }
  return buckets;
}

/** Scores of every branch the evaluation covers in one period. */
export async function loadEvaluationResults(evaluation: BranchEvaluation, window: EvaluationWindow, locale: string): Promise<BranchResult[]> {
  const [branches, accounts, buckets] = await Promise.all([listBranchChoices(), listRoleAccounts(), loadBuckets(window)]);
  const workers = accounts.filter((account) => account.role === "worker").map(({ id, name, branchId }) => ({ id, name, branchId }));
  return buildEvaluationResults({ evaluation, branches, workers, buckets, locale });
}
