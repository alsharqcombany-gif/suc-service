"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseDecision, parseReviewNote, type ReviewError, type WorkError } from "./model";
import { cancelTask, decideReport, finishTask, reportWorkError } from "./server";

/** Follow-up's final decision on a Worker's report (`work:review`). */
export async function reviewWorkReport(reportId: unknown, decision: unknown, note: unknown): Promise<{ ok: true } | { ok: false; error: ReviewError }> {
  const parsedDecision = parseDecision(decision);
  const parsedNote = parseReviewNote(note);
  if (!isUuid(reportId) || !parsedDecision || !parsedNote.ok) return { ok: false, error: "invalid" };
  const auth = await authorize("work:review");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await decideReport(auth.user.id, reportId, parsedDecision, parsedNote.value);
  } catch (error) {
    reportWorkError("review", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * "Finish" on the Worker's own task in progress (`work:submit`). The server
 * reads the task's real type and validates the form (inspection for handover)
 * against it.
 */
export async function finishWorkTask(reportId: unknown, input: unknown): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await finishTask(auth.user.id, reportId, (input && typeof input === "object" ? input : {}) as Record<string, unknown>);
  } catch (error) {
    reportWorkError("finish", error);
    return { ok: false, error: "failed" };
  }
}

/** Cancels the Worker's own task in progress (`work:submit`). */
export async function cancelWorkTask(reportId: unknown): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await cancelTask(auth.user.id, reportId);
  } catch (error) {
    reportWorkError("cancel", error);
    return { ok: false, error: "failed" };
  }
}
