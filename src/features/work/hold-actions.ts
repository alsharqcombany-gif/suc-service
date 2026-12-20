"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseHoldReason, type HoldError } from "./holds";
import { addHold, decideHold, reportHoldError, resumeHold } from "./holds-server";

/**
 * Pauses the caller's own task in progress for one of higher priority (`work:submit`), with a reason:
 * 15 minutes (at once the first time, then by request) or open-ended (always by request).
 */
export async function holdWorkTask(reportId: unknown, reason: unknown, openEnded: unknown): Promise<{ ok: true; outcome: "granted" | "requested" } | { ok: false; error: HoldError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const why = parseHoldReason(reason);
  if (why === null || typeof openEnded !== "boolean") return { ok: false, error: "reason" };
  const auth = await authorize("work:submit", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await addHold(auth.user.id, reportId, why, openEnded);
  } catch (error) {
    reportHoldError("add", error);
    return { ok: false, error: "failed" };
  }
}

/** Resumes the caller's own task before the pause ends (`work:submit`), when no higher-priority task is open. */
export async function resumeWorkTask(reportId: unknown): Promise<{ ok: true } | { ok: false; error: HoldError }> {
  if (!isUuid(reportId)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await resumeHold(auth.user.id, reportId);
    return result.ok ? { ok: true } : result;
  } catch (error) {
    reportHoldError("resume", error);
    return { ok: false, error: "failed" };
  }
}

/** Approves or rejects a further hold (`work:hold-decide`: Admin, Follow-up); never one's own. */
export async function decideHoldRequest(holdId: unknown, approve: unknown): Promise<{ ok: true } | { ok: false; error: HoldError }> {
  if (!isUuid(holdId) || typeof approve !== "boolean") return { ok: false, error: "notFound" };
  const auth = await authorize("work:hold-decide");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await decideHold(auth.user.id, holdId, approve);
    return result.ok ? { ok: true } : result;
  } catch (error) {
    reportHoldError("decide", error);
    return { ok: false, error: "failed" };
  }
}
