import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The vehicle for a typed, normalized plate (Worker "Start" form, Driver "Add trip"): the
 * registered one if the plate exists (any branch), otherwise a new operational
 * vehicle in `branchId` with no supervisor yet. `branchId` null refuses a new
 * vehicle ("branch"). A concurrent insert of the same plate (unique index on
 * upper(plate_number)) falls back to the existing row. Store failures are
 * thrown through `fail`, so each feature keeps its own error type.
 */
export async function findOrRegisterVehicle(
  client: SupabaseClient,
  plate: string,
  branchId: string | null,
  fail: (operation: string, code: string | undefined) => Error,
): Promise<{ ok: true; id: string } | { ok: false; error: "branch" | "plate" }> {
  if (plate.length < 2 || plate.length > 20) return { ok: false, error: "plate" };
  const find = async () => {
    const { data, error } = await client.from("vehicles").select("id").ilike("plate_number", plate.replace(/[\\%_]/g, (match) => `\\${match}`)).limit(1);
    if (error) throw fail("vehiclePlate", error.code);
    return ((data ?? []) as { id: string }[])[0]?.id ?? null;
  };
  const existing = await find();
  if (existing) return { ok: true, id: existing };
  if (!branchId) return { ok: false, error: "branch" };
  const branch = await client.from("branches").select("id").eq("id", branchId).maybeSingle();
  if (branch.error) throw fail("branch", branch.error.code);
  if (!branch.data) return { ok: false, error: "branch" };
  const { data, error } = await client.from("vehicles").insert({ plate_number: plate, branch_id: branchId }).select("id").single();
  if (error?.code === "23505") {
    const raced = await find();
    if (raced) return { ok: true, id: raced };
  }
  if (error?.code === "23514") return { ok: false, error: "plate" };
  if (error || !data) throw fail("vehicleCreate", error?.code);
  return { ok: true, id: (data as { id: string }).id };
}
