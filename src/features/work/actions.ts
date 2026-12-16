"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseDecision, parseReviewNote, type ReviewError, type WorkError } from "./model";
import { OWN_TASKS_PAGE, type WorkReport } from "./model";
import { cancelTask, decideReport, finishTask, listOwnReports, reportWorkError } from "./server";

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

/** A timestamp as PostgREST returns it, e.g. 2026-12-15T11:45:52.646035+00:00 (strict: it goes into a filter). */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The next page of the signed-in Worker's own tasks after `after` (the last
 * task shown), for "Load more" (`work:submit`, read only). Identity comes from
 * the session, never from the client; only the cursor is sent.
 */
export async function loadMoreOwnTasks(after: unknown): Promise<{ ok: true; items: WorkReport[]; hasMore: boolean } | { ok: false }> {
  const cursor = after && typeof after === "object" ? after as Record<string, unknown> : null;
  if (!cursor || !isUuid(cursor.id) || typeof cursor.createdAt !== "string" || !TIMESTAMP.test(cursor.createdAt)) return { ok: false };
  const auth = await authorize("work:submit", { readOnly: true });
  if (!auth.ok) return { ok: false };
  try {
    const page = await listOwnReports(auth.user.id, OWN_TASKS_PAGE, { createdAt: cursor.createdAt, id: cursor.id });
    return { ok: true, items: page.reports, hasMore: page.truncated };
  } catch (error) {
    reportWorkError("ownPage", error);
    return { ok: false };
  }
}
