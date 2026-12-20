"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { parseShift, type ShiftError } from "./model";
import { reportAvailabilityError, saveShift } from "./server";

/** Assigns the shift schedule of a Worker or Driver, or removes it (`shift` null): Admin, branch page (`branches:manage`). */
export async function assignShift(userId: unknown, shift: unknown): Promise<{ ok: true } | { ok: false; error: ShiftError }> {
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  const parsed = shift === null ? null : parseShift(shift);
  if (parsed && !parsed.ok) return parsed;
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await saveShift(auth.user.id, userId, parsed?.value ?? null);
  } catch (error) {
    reportAvailabilityError("assignShift", error);
    return { ok: false, error: "failed" };
  }
}
