"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { ASSIGNMENT_STATUSES, parseAssignmentInput, parseTransportInput, type AssignmentError, type AssignmentStatus } from "./model";
import { acceptAssignment, advanceAssignment, createAssignment, createTransportAssignment, reportAssignmentError } from "./server";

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

/** Accepts a task assigned to the caller (`tasks:assigned`, the responsible person only). During an active task the database accepts only one the Admin gave a time (it pauses the Worker's own). */
export async function acceptMyTask(taskId: unknown): Promise<{ ok: true } | { ok: false; error: AssignmentError }> {
  if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/i.test(taskId)) return { ok: false, error: "notFound" };
  const auth = await authorize("tasks:assigned", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await acceptAssignment(auth.user.id, taskId.toLowerCase());
    if (result.ok) revalidatePath("/[locale]", "layout");
    return result;
  } catch (error) {
    reportAssignmentError("accept", error);
    return { ok: false, error: "failed" };
  }
}

/** Moves one of the caller's assigned tasks forward one step (`tasks:assigned`, responsible or backup only). */
export async function advanceMyTask(taskId: unknown, from: unknown): Promise<{ ok: true; status: AssignmentStatus } | { ok: false; error: AssignmentError }> {
  if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/i.test(taskId) || !(ASSIGNMENT_STATUSES as readonly unknown[]).includes(from)) return { ok: false, error: "notFound" };
  const auth = await authorize("tasks:assigned", { duringTask: true });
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

/**
 * Maintenance Supervisor (`tasks:assign-transport`, 2026-12-10): from an open
 * card in scope, assign a Driver of the supervisor's own branch to move the
 * card's vehicle. The branch is the server-held one, never a request value.
 */
export async function assignCardDriver(raw: Readonly<Record<string, unknown>>): Promise<{ ok: true } | { ok: false; error: AssignmentError }> {
  const parsed = parseTransportInput(raw && typeof raw === "object" ? raw : {});
  if (!parsed.ok) return parsed;
  const auth = await authorize("tasks:assign-transport");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await createTransportAssignment({ id: auth.user.id, unrestricted: auth.user.role === "developer" }, auth.user.branchId, parsed.value);
    if (result.ok) revalidatePath("/[locale]", "layout");
    return result.ok ? { ok: true } : result;
  } catch (error) {
    reportAssignmentError("transport", error);
    return { ok: false, error: "failed" };
  }
}
