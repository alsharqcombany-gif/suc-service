"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseAppealDecision, parseAppealReason, type AppealError } from "./model";
import { decideAppeal, reportAppealError, submitAppeal, withdrawAppeal } from "./server";

type Result = { ok: true } | { ok: false; error: AppealError };

/** Appeals Follow-up's decision on a task the Worker is credited with (`appeals:submit`). The database checks every rule. */
export async function appealWorkReport(reportId: unknown, reason: unknown): Promise<Result> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const why = parseAppealReason(reason);
  if (why === null) return { ok: false, error: "reason" };
  const auth = await authorize("appeals:submit");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await submitAppeal(auth.user.id, reportId, why);
  } catch (error) {
    reportAppealError("submit", error);
    return { ok: false, error: "failed" };
  }
}

/** Withdraws the Worker's own open appeal. */
export async function withdrawWorkAppeal(appealId: unknown): Promise<Result> {
  if (!isUuid(appealId)) return { ok: false, error: "notOpen" };
  const auth = await authorize("appeals:submit");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await withdrawAppeal(auth.user.id, appealId);
  } catch (error) {
    reportAppealError("withdraw", error);
    return { ok: false, error: "failed" };
  }
}

/** Keeps, modifies or reopens the evaluation appealed against (`appeals:decide`: Admin only), with a reason. */
export async function decideWorkAppeal(appealId: unknown, input: { action: unknown; note: unknown; status?: unknown; points?: unknown; stars?: unknown }): Promise<Result> {
  if (!isUuid(appealId)) return { ok: false, error: "notOpen" };
  const decision = input && typeof input === "object" ? parseAppealDecision(input) : null;
  if (!decision) return { ok: false, error: "invalid" };
  const auth = await authorize("appeals:decide");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await decideAppeal(auth.user.id, appealId, decision);
  } catch (error) {
    reportAppealError("decide", error);
    return { ok: false, error: "failed" };
  }
}
