"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { parseNewTaskType, parsePhotoMinimums, parseTaskEvaluation, parseTaskType, parseTaskTypeNames, parseTaskTypeSettings, type RatingError } from "./model";
import { createTaskType, deleteTaskType, updateAddedTaskType, reportExcellenceError, saveTaskTypeSettings, setTaskTypeHidden } from "./server";

/**
 * "Tasks and Evaluations" (Admin Settings). Every action authorizes
 * `evaluations:manage` on the server; ratings already received never change.
 */

type Result = { ok: true } | { ok: false; error: RatingError };

async function run(source: string, operation: (adminId: string) => Promise<Result>): Promise<Result> {
  const auth = await authorize("evaluations:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportExcellenceError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/settings", "page");
  return { ok: true };
}

/**
 * Changes whether a task type counts in evaluations («بتقييم» / «بدون تقييم»),
 * its allotted time and its branch. Tasks already started keep their time.
 */
export async function saveEvaluationCard(taskType: unknown, evaluated: unknown, settings: unknown): Promise<Result> {
  const parsed = parseTaskEvaluation({ taskType, evaluated });
  if (!parsed.ok) return parsed;
  const parsedSettings = parseTaskTypeSettings(settings);
  if (!parsedSettings.ok) return parsedSettings;
  return run("save", (adminId) => saveTaskTypeSettings(adminId, parsed.value.taskType, parsed.value.evaluated, parsedSettings.value));
}

/** Adds a task type (names in ar, en, hi, ur, «بتقييم» or not, "before"/"after" photo minimums, allotted time and branch) that Workers can choose. */
export async function addTaskType(names: unknown, evaluated: unknown, photos: unknown, settings: unknown): Promise<{ ok: true; key: string } | { ok: false; error: RatingError }> {
  const parsed = parseNewTaskType({ names: names && typeof names === "object" ? (names as Record<string, unknown>) : {}, evaluated, photos, settings });
  if (!parsed.ok) return parsed;
  // The key lets the form upload the new type's image.
  let key = "";
  const result = await run("create", async (adminId) => {
    const created = await createTaskType(adminId, parsed.value.names, parsed.value.evaluated, parsed.value.photos, parsed.value.settings);
    if (created.ok) key = created.key;
    return created;
  });
  return result.ok ? { ok: true, key } : result;
}

/** Changes the names and photo minimums of a type added by the Admin. */
export async function renameAddedTaskType(taskType: unknown, names: unknown, photos: unknown): Promise<Result> {
  const type = parseTaskType(taskType);
  if (!type) return { ok: false, error: "invalidTaskType" };
  const parsed = parseTaskTypeNames(names && typeof names === "object" ? (names as Record<string, unknown>) : {});
  if (!parsed.ok) return parsed;
  const minimums = parsePhotoMinimums(photos);
  if (!minimums.ok) return minimums;
  return run("rename", (adminId) => updateAddedTaskType(adminId, type, parsed.value, minimums.value));
}

/** Hides a task type from Workers or shows it again. */
export async function setTaskTypeVisibility(taskType: unknown, hidden: unknown): Promise<Result> {
  const type = parseTaskType(taskType);
  if (!type || typeof hidden !== "boolean") return { ok: false, error: "invalidTaskType" };
  return run("hide", (adminId) => setTaskTypeHidden(adminId, type, hidden));
}

/** Deletes a type added by the Admin that no task uses yet. */
export async function removeTaskType(taskType: unknown): Promise<Result> {
  const type = parseTaskType(taskType);
  if (!type) return { ok: false, error: "invalidTaskType" };
  return run("delete", () => deleteTaskType(type));
}
