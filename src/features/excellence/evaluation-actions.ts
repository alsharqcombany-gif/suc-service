"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { evaluationWindows, parseEvaluation, parseStarValues, resolveEvaluationWindow, type BranchResult, type EvaluationError, type EvaluationWindow, type GroupWorkerResult } from "./evaluation";
import {
  createEvaluation, deleteEvaluation, getEvaluation, loadEvaluationResults, saveStarValues, setEvaluationActive, updateEvaluation,
} from "./evaluation-server";
import { reportExcellenceError } from "./server";
import { isLocale } from "@/i18n/config";

/**
 * Branch evaluation (التقييم), Admin Settings. Every action authorizes
 * `evaluations:manage` on the server; stars already received never change.
 */

type Result = { ok: true } | { ok: false; error: EvaluationError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const evaluationId = (value: unknown): string | null => (typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null);

async function run(source: string, operation: (adminId: string) => Promise<Result>): Promise<Result> {
  const auth = await authorize("evaluations:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportExcellenceError(`evaluation:${source}`, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/settings", "page");
  return { ok: true };
}

/** Saves the star values of task types (fractions allowed; empty clears a value). */
export async function saveEvaluationStars(values: unknown): Promise<Result> {
  const parsed = parseStarValues(values);
  if (!parsed.ok) return parsed;
  return run("stars", (adminId) => saveStarValues(adminId, parsed.value));
}

/** Creates an evaluation (`id` null) or replaces an existing one's configuration. */
export async function saveBranchEvaluation(id: unknown, config: unknown): Promise<Result> {
  const parsed = parseEvaluation(config);
  if (!parsed.ok) return parsed;
  if (id === null) return run("create", (adminId) => createEvaluation(adminId, parsed.value));
  const target = evaluationId(id);
  if (!target) return { ok: false, error: "notFound" };
  return run("update", (adminId) => updateEvaluation(adminId, target, parsed.value));
}

export async function setBranchEvaluationActive(id: unknown, active: unknown): Promise<Result> {
  const target = evaluationId(id);
  if (!target || typeof active !== "boolean") return { ok: false, error: "notFound" };
  return run("activate", (adminId) => setEvaluationActive(adminId, target, active));
}

export async function removeBranchEvaluation(id: unknown): Promise<Result> {
  const target = evaluationId(id);
  if (!target) return { ok: false, error: "notFound" };
  return run("delete", () => deleteEvaluation(target));
}

export type EvaluationResults = { ok: true; period: string; windows: EvaluationWindow[]; results: BranchResult[]; workers: GroupWorkerResult[] } | { ok: false; error: EvaluationError };

/** Scores of every branch (or chosen Worker) an evaluation covers, for one of its periods (a read: allowed while viewing as). */
export async function loadBranchEvaluationResults(id: unknown, period: unknown, locale: unknown): Promise<EvaluationResults> {
  const auth = await authorize("evaluations:manage", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const target = evaluationId(id);
  if (!target) return { ok: false, error: "notFound" };
  try {
    const evaluation = await getEvaluation(target);
    if (!evaluation) return { ok: false, error: "notFound" };
    const now = Date.now();
    const window = resolveEvaluationWindow(evaluation, period, now);
    if (!window) return { ok: false, error: "invalidPeriod" };
    const outcome = await loadEvaluationResults(evaluation, window, typeof locale === "string" && isLocale(locale) ? locale : "ar");
    return { ok: true, period: window.key, windows: evaluationWindows(evaluation, now), results: outcome.branches, workers: outcome.workers };
  } catch (error) {
    reportExcellenceError("evaluation:results", error);
    return { ok: false, error: "failed" };
  }
}
