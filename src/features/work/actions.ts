"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseDecision, parseReviewNote, type ReviewError } from "./model";
import { decideReport, reportWorkError } from "./server";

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
