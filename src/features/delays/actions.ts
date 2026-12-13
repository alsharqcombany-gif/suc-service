"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { cardInScope } from "@/features/maintenance/server";
import { isUuid, parseLocalDateTime } from "@/features/maintenance/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { hearsDelay, isExtensionReason } from "./model";
import {
  actOnDelay, decideExtension, getDelay, getExtension, reportDelayError, requestExtension, runDelayMonitor, type DelayWriteError,
} from "./server";

export type DelayActionResult = { ok: true } | { ok: false; error: DelayWriteError | "forbidden" | "failed" };

const note = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : null);

/**
 * The Maintenance Supervisor asks to move an open card's expected completion
 * (`maintenance:manage`, card in their scope). `due` is a Saudi local
 * date-time ("YYYY-MM-DDTHH:mm").
 */
export async function requestCardExtension(cardId: unknown, reason: unknown, text: unknown, due: unknown): Promise<DelayActionResult> {
  const dueAt = parseLocalDateTime(due);
  if (!isUuid(cardId) || !isExtensionReason(reason) || !dueAt) return { ok: false, error: "invalid" };
  const auth = await authorize("maintenance:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    if (!(await cardInScope(createSupabaseAdminClient(), { id: auth.user.id, unrestricted: auth.user.role === "developer" }, cardId))) return { ok: false, error: "not_found" };
    const result = await requestExtension(auth.user.id, cardId, reason, note(text), dueAt);
    if (result.ok) await runDelayMonitor();
    return result;
  } catch (error) {
    reportDelayError("request", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * Approve or reject a pending request (`maintenance:extension-decide`:
 * Follow-up, Admin), or reverse the latest decision (`override`,
 * `maintenance:extension-override`: Admin). Nobody decides their own request.
 */
export async function decideCardExtension(requestId: unknown, approve: unknown, text: unknown, override: unknown): Promise<DelayActionResult> {
  if (!isUuid(requestId) || typeof approve !== "boolean") return { ok: false, error: "invalid" };
  const reverse = override === true;
  const auth = await authorize(reverse ? "maintenance:extension-override" : "maintenance:extension-decide");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const request = await getExtension(requestId);
    if (!request) return { ok: false, error: "not_found" };
    const result = await decideExtension(auth.user.id, requestId, approve, note(text), reverse);
    if (result.ok) await runDelayMonitor();
    return result;
  } catch (error) {
    reportDelayError("decide", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * Acts on a delay. `reason`: only the responsible person. `acknowledge` and
 * `resolve` (road incidents): readers who hear about it other than the
 * responsible person (Follow-up, Admin). `note`: anyone who hears about it.
 */
export async function actOnDelayAction(delayId: unknown, action: unknown, text: unknown): Promise<DelayActionResult> {
  if (!isUuid(delayId) || (action !== "reason" && action !== "acknowledge" && action !== "note" && action !== "resolve")) return { ok: false, error: "invalid" };
  const auth = await authorize();
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const delay = await getDelay(delayId);
    if (!delay) return { ok: false, error: "not_found" };
    const responsible = delay.responsibleId === auth.user.id;
    // Seeing it at any level: the responsible person, or a reader whose role hears this level (or above).
    const sees = responsible || hearsDelay(auth.user.id, auth.user.role, delay);
    const allowed = action === "reason" ? responsible
      : action === "note" ? sees
      : sees && !responsible && hasPermission(auth.user.role, "notifications:operational");
    if (!allowed) return { ok: false, error: "forbidden" };
    const result = await actOnDelay(auth.user.id, delayId, action, note(text));
    return result;
  } catch (error) {
    reportDelayError("act", error);
    return { ok: false, error: "failed" };
  }
}
