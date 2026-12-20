import "server-only";
import { cache } from "react";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inChunks } from "@/lib/supabase/in-chunks";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { limitedByActiveTask, type ActiveTask, type Availability, type ShiftError, type ShiftSchedule } from "./model";

/**
 * Shift schedules (`person_shifts`), the statuses derived from them and from the person's work, and
 * the active-task lock (migration 20261220150000). Server-only; callers authorize first.
 */

class AvailabilityStoreError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`availability ${operation} failed (${code ?? "unknown"})`);
    this.name = "AvailabilityStoreError";
  }
}

export function reportAvailabilityError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `availability:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

/** Both statuses of each person, and when their next shift begins. */
export async function loadAvailability(userIds: readonly string[]): Promise<Map<string, Availability>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await createSupabaseAdminClient().rpc("people_availability", { p_users: [...userIds] });
  if (error) throw new AvailabilityStoreError("load", error.code);
  return new Map(((data ?? []) as { user_id: string; available: boolean; working: boolean; scheduled: boolean; next_shift_at: string | null }[])
    .map((row) => [row.user_id, { available: row.available, working: row.working, scheduled: row.scheduled, nextShiftAt: row.next_shift_at }]));
}

// ── Schedules ───────────────────────────────────────────────────────────────

type ShiftRow = { user_id: string; work_days: number[]; starts_at: string; ends_at: string; second_starts_at: string | null; second_ends_at: string | null };

/** The assigned schedules of these people; somebody without one is missing. */
export async function loadShifts(userIds: readonly string[]): Promise<Map<string, ShiftSchedule>> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await inChunks(userIds, (chunk) => createSupabaseAdminClient().from("person_shifts")
    .select("user_id,work_days,starts_at,ends_at,second_starts_at,second_ends_at").in("user_id", chunk));
  if (error) throw new AvailabilityStoreError("shifts", error.code);
  const clock = (value: string | null) => value?.slice(0, 5) ?? null;
  return new Map(((data ?? []) as ShiftRow[]).map((row) => [row.user_id, {
    days: row.work_days, starts: clock(row.starts_at)!, ends: clock(row.ends_at)!, secondStarts: clock(row.second_starts_at), secondEnds: clock(row.second_ends_at),
  }]));
}

/** Assigns a Worker's or Driver's schedule, or removes it (`shift` null). */
export async function saveShift(adminId: string, userId: string, shift: ShiftSchedule | null): Promise<{ ok: true } | { ok: false; error: ShiftError }> {
  const client = createSupabaseAdminClient();
  const account = await client.auth.admin.getUserById(userId);
  if (account.error || !account.data.user || !limitedByActiveTask(resolveRoleFromAppMetadata(account.data.user.app_metadata))) return { ok: false, error: "notFound" };
  const { error } = shift === null
    ? await client.from("person_shifts").delete().eq("user_id", userId)
    : await client.from("person_shifts").upsert({
      user_id: userId, work_days: [...shift.days], starts_at: shift.starts, ends_at: shift.ends, second_starts_at: shift.secondStarts, second_ends_at: shift.secondEnds,
      updated_by: adminId, updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
  if (error) throw new AvailabilityStoreError("saveShift", error.code);
  return { ok: true };
}

// ── Active-task lock ────────────────────────────────────────────────────────

/**
 * What limits this Worker or Driver to their task card (`person_task_lock`); empty when nothing does.
 * null: it could not be checked, which `authorize()` treats as limited. Memoized per render pass.
 */
export const loadTaskLock = cache(async (userId: string): Promise<readonly ActiveTask[] | null> => {
  try {
    const { data, error } = await createSupabaseAdminClient().rpc("person_task_lock", { p_user: userId });
    if (error) throw new AvailabilityStoreError("lock", error.code);
    return ((data ?? []) as { kind: ActiveTask["kind"]; id: string; task_id: string | null }[]).map((row) => ({ kind: row.kind, id: row.id, taskId: row.task_id }));
  } catch (error) {
    reportAvailabilityError("lock", error);
    return null;
  }
});

/** The database refused a second task or trip while one is active (`suc:active_task`). */
export function isActiveTaskRefusal(error: { message?: string } | null | undefined): boolean {
  return Boolean(error?.message?.includes("suc:active_task"));
}
