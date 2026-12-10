"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { reportMonitorError, requestCardUpdate } from "./server";

export type RequestUpdateResult =
  | { ok: true }
  | { ok: false; error: "invalid" | "forbidden" | "not_found" | "closed" | "already_requested" | "failed" };

const NOTE_MAX = 500;

/**
 * Follow-up "Request update" on a maintenance card: records the request in the
 * card history and notifies the vehicle's supervisor. Refused while an earlier
 * request is still unanswered, so repeats and double clicks are harmless.
 */
export async function requestCardUpdateAction(cardId: unknown, note: unknown): Promise<RequestUpdateResult> {
  if (!isUuid(cardId) || (note !== null && note !== undefined && typeof note !== "string")) return { ok: false, error: "invalid" };
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length > NOTE_MAX) return { ok: false, error: "invalid" };
  const auth = await authorize("maintenance:request-update");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await requestCardUpdate(auth.user.id, cardId.toLowerCase(), text || null);
    if (result !== "ok") return { ok: false, error: result };
    revalidatePath(`/cards/${cardId}`);
    return { ok: true };
  } catch (error) {
    reportMonitorError("request-update", error);
    return { ok: false, error: "failed" };
  }
}
