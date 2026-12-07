"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { isSavedKind } from "./model";
import { reportSavedError, setSaved } from "./server";

export type SavedActionResult = { ok: true } | { ok: false; error: "invalid" | "forbidden" | "notFound" | "failed" };

/** Bookmarks (`saved: true`) or removes the bookmark of a vehicle or maintenance card for the signed-in user. */
export async function toggleSavedItem(kind: unknown, id: unknown, saved: unknown): Promise<SavedActionResult> {
  if (!isSavedKind(kind) || !isUuid(id) || typeof saved !== "boolean") return { ok: false, error: "invalid" };
  const auth = await authorize("saved:use");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await setSaved(auth.user.id, kind, id, saved);
    return result === "ok" ? { ok: true } : { ok: false, error: "notFound" };
  } catch (error) {
    reportSavedError("toggle", error);
    return { ok: false, error: "failed" };
  }
}
