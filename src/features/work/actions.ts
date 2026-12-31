"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import type { FollowupInputs } from "@/features/excellence/evaluation";
import { loadFollowupInputs } from "@/features/excellence/evaluation-server";
import { parseDecision, parseReviewNote, parseReviewRating, parseReviewStars, type ReviewError, type WorkError } from "./model";
import { MY_WORK_PAGE, OWN_TASKS_PAGE, type ReviewCursor, type TakenTask, type WorkReport } from "./model";
import { creditedWorkerIds, decideReport, editTask, finishTask, listOwnReports, listReviewReports, listTakenToday, reportWorkError, workBranchIds } from "./server";

/**
 * Follow-up's final decision on a Worker's report (`work:review`). An
 * approval requires Follow-up's 0–10 points and/or 1–10 stars when an active
 * evaluation covering the task's Workers uses them (checked here, never
 * trusted from the page); values no evaluation needs are not stored.
 */
export async function reviewWorkReport(reportId: unknown, decision: unknown, note: unknown, rating?: unknown, stars?: unknown): Promise<{ ok: true } | { ok: false; error: ReviewError }> {
  const parsedDecision = parseDecision(decision);
  const parsedNote = parseReviewNote(note);
  const parsedRating = parseReviewRating(rating);
  const parsedStars = parseReviewStars(stars);
  if (!isUuid(reportId) || !parsedDecision || !parsedNote.ok || !parsedRating.ok || !parsedStars.ok) return { ok: false, error: "invalid" };
  const auth = await authorize("work:review");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    let points: number | null = null;
    let given: number | null = null;
    if (parsedDecision === "approved") {
      const inputs = (await loadFollowupInputs(await creditedWorkerIds([reportId]))).get(reportId) ?? { points: false, stars: false };
      if (inputs.points && parsedRating.value === null) return { ok: false, error: "pointsRequired" };
      if (inputs.stars && parsedStars.value === null) return { ok: false, error: "starsRequired" };
      points = inputs.points ? parsedRating.value : null;
      given = inputs.stars ? parsedStars.value : null;
    }
    return await decideReport(auth.user.id, reportId, parsedDecision, parsedNote.value, points, given);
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
export async function finishWorkTask(reportId: unknown, input: unknown): Promise<{ ok: true; status: "pending" | "recorded" } | { ok: false; error: WorkError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await finishTask(auth.user.id, reportId, (input && typeof input === "object" ? input : {}) as Record<string, unknown>);
  } catch (error) {
    reportWorkError("finish", error);
    return { ok: false, error: "failed" };
  }
}

/** Saves the notes of the Worker's own task in progress (`work:submit`). */
export async function editWorkTask(reportId: unknown, input: unknown): Promise<{ ok: true } | { ok: false; error: WorkError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await editTask(auth.user.id, reportId, (input && typeof input === "object" ? input : {}) as Record<string, unknown>);
  } catch (error) {
    reportWorkError("edit", error);
    return { ok: false, error: "failed" };
  }
}

/** A timestamp as PostgREST returns it, e.g. 2026-12-15T11:45:52.646035+00:00 (strict: it goes into a filter). */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The next page of the signed-in Worker's own tasks after `after` (the last
 * task shown), for "Load more" (`work:submit`, read only). Identity comes from
 * the session, never from the client; only the cursor is sent, and whether the
 * "My work" page asks (longer pages than the dashboard card).
 */
export async function loadMoreOwnTasks(after: unknown, workPage: unknown = false): Promise<{ ok: true; items: WorkReport[]; hasMore: boolean } | { ok: false }> {
  const cursor = after && typeof after === "object" ? after as Record<string, unknown> : null;
  if (!cursor || !isUuid(cursor.id) || typeof cursor.createdAt !== "string" || !TIMESTAMP.test(cursor.createdAt)) return { ok: false };
  const auth = await authorize("work:submit", { readOnly: true });
  if (!auth.ok) return { ok: false };
  try {
    const page = await listOwnReports(auth.user.id, workPage === true ? MY_WORK_PAGE : OWN_TASKS_PAGE, { createdAt: cursor.createdAt, id: cursor.id });
    return { ok: true, items: page.reports, hasMore: page.truncated };
  } catch (error) {
    reportWorkError("ownPage", error);
    return { ok: false };
  }
}

/** What the Start form must not offer again, as it is now: the page may have been open for hours (`work:submit`, read only). null: could not be read. */
export async function loadTakenToday(): Promise<TakenTask[] | null> {
  const auth = await authorize("work:submit", { readOnly: true, duringTask: true });
  if (!auth.ok) return null;
  try {
    return await listTakenToday(await workBranchIds(auth.user.role, auth.user.branchId));
  } catch (error) {
    reportWorkError("taken", error);
    return null;
  }
}

/** The next finished tasks of one Worker on Follow-up's review page (`work:review`, read only), with what each needs when it is approved. */
export async function loadMoreReviewReports(workerId: unknown, after: unknown): Promise<{ ok: true; items: WorkReport[]; hasMore: boolean; inputs: Record<string, FollowupInputs> } | { ok: false }> {
  const value = after && typeof after === "object" ? after as Record<string, unknown> : null;
  if (!isUuid(workerId) || !value || !isUuid(value.id) || typeof value.at !== "string" || !TIMESTAMP.test(value.at) || (value.phase !== "pending" && value.phase !== "decided")) return { ok: false };
  const cursor: ReviewCursor = { phase: value.phase, at: value.at, id: value.id };
  const auth = await authorize("work:review", { readOnly: true });
  if (!auth.ok) return { ok: false };
  try {
    const page = await listReviewReports(workerId, cursor);
    const pending = page.reports.filter((report) => report.status === "pending").map((report) => report.id);
    return { ok: true, items: page.reports, hasMore: page.hasMore, inputs: Object.fromEntries(await loadFollowupInputs(await creditedWorkerIds(pending))) };
  } catch (error) {
    reportWorkError("reviewPage", error);
    return { ok: false };
  }
}
