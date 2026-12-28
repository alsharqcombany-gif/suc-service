import "server-only";
import { cache } from "react";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { ActiveTask, Availability, PickedShift, ShiftError, ShiftNames, ShiftPeriod, ShiftSchedule, WorkShift } from "./model";

/**
 * The Admin's shifts (`work_shifts`, migration 20261220210000), the one each person picked
 * (`person_shifts`), the statuses derived from them and from the person's work, and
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

// ── Shifts ──────────────────────────────────────────────────────────────────

type Result = { ok: true } | { ok: false; error: ShiftError };
type ShiftRow = { id: string; names: ShiftNames; work_days: number[]; starts_at: string; ends_at: string; second_starts_at: string | null; second_ends_at: string | null; day_hours: Record<string, string[]> };

/** `day_hours`: day → start and end, then those of the second period (migration 20261228100000). */
const dayHoursColumn = (shift: ShiftSchedule) => Object.fromEntries(Object.entries(shift.dayHours).map(([day, own]) =>
  [day, own.secondStarts && own.secondEnds ? [own.starts, own.ends, own.secondStarts, own.secondEnds] : [own.starts, own.ends]]));
const readDayHours = (column: ShiftRow["day_hours"]): ShiftSchedule["dayHours"] => Object.fromEntries(Object.entries(column).map(([day, [starts, ends, secondStarts = null, secondEnds = null]]) =>
  [day, { starts, ends, secondStarts, secondEnds }]));

const scheduleColumns = (shift: ShiftSchedule) => ({ work_days: [...shift.days], starts_at: shift.starts, ends_at: shift.ends, second_starts_at: shift.secondStarts, second_ends_at: shift.secondEnds, day_hours: dayHoursColumn(shift) });

const SHIFT_COLUMNS = "id,names,work_days,starts_at,ends_at,second_starts_at,second_ends_at,day_hours";
const clock = (value: string | null) => value?.slice(0, 5) ?? null;
const readShift = (row: ShiftRow): WorkShift => ({
  id: row.id, names: row.names,
  schedule: { days: row.work_days, starts: clock(row.starts_at)!, ends: clock(row.ends_at)!, secondStarts: clock(row.second_starts_at), secondEnds: clock(row.second_ends_at), dayHours: readDayHours(row.day_hours) },
});

/** Every shift the Admin defined, oldest first. */
export async function listWorkShifts(): Promise<WorkShift[]> {
  const { data, error } = await createSupabaseAdminClient().from("work_shifts")
    .select(SHIFT_COLUMNS).order("created_at").order("id").limit(500);
  if (error) throw new AvailabilityStoreError("shifts", error.code);
  return ((data ?? []) as ShiftRow[]).map(readShift);
}

export async function createWorkShift(adminId: string, names: ShiftNames, shift: ShiftSchedule): Promise<Result> {
  const { error } = await createSupabaseAdminClient().from("work_shifts").insert({ names, ...scheduleColumns(shift), created_by: adminId, updated_by: adminId });
  if (error) throw new AvailabilityStoreError("createShift", error.code);
  return { ok: true };
}

/** Changes a shift; the database applies the new days and hours to everybody on it. */
export async function updateWorkShift(adminId: string, id: string, names: ShiftNames, shift: ShiftSchedule): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("work_shifts")
    .update({ names, ...scheduleColumns(shift), updated_by: adminId, updated_at: new Date().toISOString() }).eq("id", id).select("id");
  if (error) throw new AvailabilityStoreError("updateShift", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Deletes a shift nobody is on (the database refuses otherwise). */
export async function deleteWorkShift(id: string): Promise<Result> {
  const { data, error } = await createSupabaseAdminClient().from("work_shifts").delete().eq("id", id).select("id");
  if (error?.code === "23503") return { ok: false, error: "inUse" };
  if (error) throw new AvailabilityStoreError("deleteShift", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** The shift this person picked, and their period on its special days; null when they picked none. */
export async function loadPersonShift(userId: string): Promise<PickedShift | null> {
  const { data, error } = await createSupabaseAdminClient().from("person_shifts").select(`day_period,shift:work_shifts(${SHIFT_COLUMNS})`).eq("user_id", userId).maybeSingle();
  if (error) throw new AvailabilityStoreError("personShift", error.code);
  const row = data as unknown as { day_period: ShiftPeriod | null; shift: ShiftRow | null } | null;
  return row?.shift ? { shift: readShift(row.shift), period: row.day_period } : null;
}

/**
 * Puts a person on a shift (picked by themselves, or assigned by the Admin: `actorId`); the database
 * copies its days and hours. `period`: the one they work on its special days with two. False: the shift no longer exists.
 */
export async function pickShift(userId: string, { shift, period }: PickedShift, actorId: string = userId): Promise<boolean> {
  const { error } = await createSupabaseAdminClient().from("person_shifts")
    .upsert({ user_id: userId, shift_id: shift.id, day_period: period, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error?.code === "23503") return false;
  if (error) throw new AvailabilityStoreError("pickShift", error.code);
  return true;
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
