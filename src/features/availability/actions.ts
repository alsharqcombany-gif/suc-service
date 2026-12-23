"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseShift, parseShiftNames, type ShiftError } from "./model";
import { createWorkShift, deleteWorkShift, reportAvailabilityError, updateWorkShift } from "./server";

/**
 * "Shift schedules" (Admin Settings): the shifts employees pick from. Every action authorizes `branches:manage`.
 */

type Result = { ok: true } | { ok: false; error: ShiftError };

async function run(source: string, operation: (adminId: string) => Promise<Result>): Promise<Result> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportAvailabilityError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/profile", "page");
  revalidatePath("/[locale]/account/settings", "page");
  revalidatePath("/[locale]/admin/[section]/[id]/[kind]/[itemId]", "page");
  return { ok: true };
}

/** Adds a shift (`id` null) or changes one; a change applies to everybody on it. */
export async function saveWorkShift(id: unknown, names: unknown, shift: unknown): Promise<Result> {
  if (id !== null && !isUuid(id)) return { ok: false, error: "notFound" };
  const parsedNames = parseShiftNames(names);
  if (!parsedNames.ok) return parsedNames;
  const parsed = parseShift(shift);
  if (!parsed.ok) return parsed;
  return run("saveShift", (adminId) => id === null ? createWorkShift(adminId, parsedNames.value, parsed.value) : updateWorkShift(adminId, id, parsedNames.value, parsed.value));
}

export async function removeWorkShift(id: unknown): Promise<Result> {
  if (!isUuid(id)) return { ok: false, error: "notFound" };
  return run("deleteShift", () => deleteWorkShift(id));
}
