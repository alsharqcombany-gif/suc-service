"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { parseNewTaskType, parsePhotoMinimums, parseTaskRating, parseTaskType, parseTaskTypeNames, parseTaskTypeSettings, type RatingError } from "./model";
import { createTaskType, deleteTaskType, updateAddedTaskType, reportExcellenceError, saveTaskRating, setTaskTypeHidden } from "./server";

/**
 * "Tasks and Evaluations" (Admin profile). Every action authorizes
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
  revalidatePath("/[locale]/account/profile", "page");
  return { ok: true };
}

/**
 * Changes a task type's 1–5 rating (`null` clears it, built-in types only),
 * its allotted time and its branch. Tasks already started keep their time.
 */
export async function saveEvaluationCard(taskType: unknown, rating: unknown, settings: unknown): Promise<Result> {
  const parsed = parseTaskRating({ taskType, rating });
  if (!parsed.ok) return parsed;
  const parsedSettings = parseTaskTypeSettings(settings);
  if (!parsedSettings.ok) return parsedSettings;
  return run("save", (adminId) => saveTaskRating(adminId, parsed.value.taskType, parsed.value.rating, parsedSettings.value));
}

/** Adds a task type (names in ar, en, hi, ur, a rating, "before"/"after" photo minimums, allotted time and branch) that Workers can choose. */
export async function addTaskType(names: unknown, rating: unknown, photos: unknown, settings: unknown): Promise<Result> {
  const parsed = parseNewTaskType({ names: names && typeof names === "object" ? (names as Record<string, unknown>) : {}, rating, photos, settings });
  if (!parsed.ok) return parsed;
  return run("create", async (adminId) => {
    const created = await createTaskType(adminId, parsed.value.names, parsed.value.rating, parsed.value.photos, parsed.value.settings);
    return created.ok ? { ok: true } : created;
  });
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
