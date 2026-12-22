"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isBranchTeamMember } from "@/features/branches/profiles";
import { isUuid } from "@/features/maintenance/model";
import { defaultLocale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseShift, parseShiftNames, type ShiftError } from "./model";
import { createWorkShift, deleteWorkShift, listWorkShifts, pickShift, reportAvailabilityError, updateWorkShift } from "./server";

/**
 * "Shift schedules" (Admin profile): the shifts employees pick from; and the Admin putting one team
 * member on a shift from that person's page (user request 2026-12-22). Every action authorizes `branches:manage`.
 */

type Result = { ok: true } | { ok: false; error: ShiftError };

async function run(source: string, operation: (adminId: string) => Promise<Result>): Promise<Result> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportAvailabilityError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/profile", "page");
  revalidatePath("/[locale]/admin/[section]/[id]/[kind]/[itemId]", "page");
  return { ok: true };
}

/** Adds a shift (`id` null) or changes one; a change applies to everybody on it. */
export async function saveWorkShift(id: unknown, names: unknown, shift: unknown): Promise<Result> {
  if (id !== null && !isUuid(id)) return { ok: false, error: "notFound" };
  const parsedNames = parseShiftNames(names);
  if (!parsedNames.ok) return parsedNames;
  const parsed = parseShift(shift);
  if (!parsed.ok) return parsed;
  return run("saveShift", (adminId) => id === null ? createWorkShift(adminId, parsedNames.value, parsed.value) : updateWorkShift(adminId, id, parsedNames.value, parsed.value));
}

export async function removeWorkShift(id: unknown): Promise<Result> {
  if (!isUuid(id)) return { ok: false, error: "notFound" };
  return run("deleteShift", () => deleteWorkShift(id));
}

/**
 * The Admin puts a member of a branch team on one of the defined shifts, or moves them to another
 * (user request 2026-12-22). The same effect as the person picking it in their profile: it decides
 * when they are Working. The person may still pick another shift in their own profile afterwards.
 */
export async function assignPersonShift(branchId: unknown, userId: unknown, shiftId: unknown): Promise<Result> {
  if (!isUuid(branchId) || !isUuid(userId)) return { ok: false, error: "notOnTeam" };
  if (!isUuid(shiftId)) return { ok: false, error: "notFound" };
  return run("assignShift", async (adminId) => {
    if (!(await isBranchTeamMember(branchId, userId))) return { ok: false, error: "notOnTeam" };
    const shift = (await listWorkShifts()).find((item) => item.id === shiftId);
    if (!shift || !(await pickShift(userId, shift.id, adminId))) return { ok: false, error: "notFound" };
    await syncProfileShiftName(userId, shift.names[defaultLocale]);
    return { ok: true };
  });
}

/**
 * Keeps the shift text in the person's saved profile in step (what their own profile form saves too).
 * `person_shifts` alone decides when they are Working, so a failure here is logged, not refused.
 */
async function syncProfileShiftName(userId: string, name: string): Promise<void> {
  try {
    const admin = createSupabaseAdminClient().auth.admin;
    const { data, error } = await admin.getUserById(userId);
    if (error) throw error;
    const metadata = (data.user?.user_metadata ?? {}) as Record<string, unknown>;
    const profile = metadata.profile;
    // A profile not completed yet: the person chooses everything at first sign-in (the shift is already set).
    if (!profile || typeof profile !== "object" || (profile as Record<string, unknown>).shift === name) return;
    const update = await admin.updateUserById(userId, { user_metadata: { ...metadata, profile: { ...profile, shift: name } } });
    if (update.error) throw update.error;
  } catch (error) {
    reportAvailabilityError("assignShiftProfile", error);
  }
}
