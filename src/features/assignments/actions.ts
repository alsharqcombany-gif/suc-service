"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { ASSIGNMENT_STATUSES, parseAssignmentInput, type AssignmentError, type AssignmentStatus } from "./model";
import { advanceAssignment, createAssignment, reportAssignmentError } from "./server";

/** Assigns a task to a member of a branch team (`tasks:assign`, Admin). */
export async function assignTask(raw: Readonly<Record<string, unknown>>): Promise<{ ok: true } | { ok: false; error: AssignmentError }> {
  const parsed = parseAssignmentInput(raw && typeof raw === "object" ? raw : {});
  if (!parsed.ok) return parsed;
  const auth = await authorize("tasks:assign");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await createAssignment(auth.user.id, parsed.value);
    return result.ok ? { ok: true } : result;
  } catch (error) {
    reportAssignmentError("assign", error);
    return { ok: false, error: "failed" };
  }
}

/** Moves one of the caller's assigned tasks forward one step (`tasks:assigned`, responsible or backup only). */
export async function advanceMyTask(taskId: unknown, from: unknown): Promise<{ ok: true; status: AssignmentStatus } | { ok: false; error: AssignmentError }> {
  if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/i.test(taskId) || !(ASSIGNMENT_STATUSES as readonly unknown[]).includes(from)) return { ok: false, error: "notFound" };
  const auth = await authorize("tasks:assigned");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await advanceAssignment(auth.user.id, taskId.toLowerCase(), from as AssignmentStatus);
    if (result.ok) revalidatePath("/[locale]", "layout");
    return result;
  } catch (error) {
    reportAssignmentError("advance", error);
    return { ok: false, error: "failed" };
  }
}
