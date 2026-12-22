"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { ASSIGNMENT_STATUSES, parseAssignmentInput, parseTransportInput, type AssignmentError, type AssignmentStatus } from "./model";
import { acceptAssignment, advanceAssignment, createAssignment, createTransportAssignment, holdAssignment, reportAssignmentError, resumeAssignment } from "./server";
import { parseHoldReason, type HoldError } from "@/features/work/holds";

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

const TASK_ID = /^[0-9a-f-]{36}$/i;

/**
 * Puts one of the caller's assigned tasks on hold (`tasks:assigned`, 2026-12-22): the person who started
 * it (Worker, Driver or Maintenance Supervisor), with a reason, for 15 minutes or open-ended.
 */
export async function holdMyTask(taskId: unknown, reason: unknown, openEnded: unknown): Promise<{ ok: true; outcome: "granted" | "requested" } | { ok: false; error: HoldError }> {
  if (typeof taskId !== "string" || !TASK_ID.test(taskId)) return { ok: false, error: "notFound" };
  const why = parseHoldReason(reason);
  if (why === null || typeof openEnded !== "boolean") return { ok: false, error: "reason" };
  const auth = await authorize("tasks:assigned", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await holdAssignment(auth.user.id, taskId.toLowerCase(), why, openEnded);
    if (result.ok) revalidatePath("/[locale]", "layout");
    return result;
  } catch (error) {
    reportAssignmentError("hold", error);
    return { ok: false, error: "failed" };
  }
}

/** Resumes one of the caller's assigned tasks on hold (`tasks:assigned`). */
export async function resumeMyTask(taskId: unknown): Promise<{ ok: true } | { ok: false; error: HoldError }> {
  if (typeof taskId !== "string" || !TASK_ID.test(taskId)) return { ok: false, error: "notFound" };
  const auth = await authorize("tasks:assigned", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await resumeAssignment(auth.user.id, taskId.toLowerCase());
    if (result.ok) revalidatePath("/[locale]", "layout");
    return result;
  } catch (error) {
    reportAssignmentError("resume", error);
    return { ok: false, error: "failed" };
  }
}
