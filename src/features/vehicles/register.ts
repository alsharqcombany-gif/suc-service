import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The vehicle for a typed, normalized plate (Worker "Start" form, Driver "Add trip"): the
 * registered one if the plate exists in `branchId`, otherwise a new operational
 * vehicle in `branchId` with no supervisor yet. A plate registered in another
 * branch is refused ("otherBranch": strict branch isolation, user decision
 * 2026-12-15, replacing the 2026-12-10 any-branch rule). `branchId` null refuses
 * ("branch"). A concurrent insert of the same plate (unique index on
 * upper(plate_number)) falls back to the existing row. Store failures are
 * thrown through `fail`, so each feature keeps its own error type.
 */
export async function findOrRegisterVehicle(
  client: SupabaseClient,
  plate: string,
  branchId: string | null,
  fail: (operation: string, code: string | undefined) => Error,
): Promise<{ ok: true; id: string } | { ok: false; error: "branch" | "plate" | "otherBranch" }> {
  if (plate.length < 2 || plate.length > 20) return { ok: false, error: "plate" };
  if (!branchId) return { ok: false, error: "branch" };
  const find = async () => {
    const { data, error } = await client.from("vehicles").select("id,branch_id").ilike("plate_number", plate.replace(/[\\%_]/g, (match) => `\\${match}`)).limit(1);
    if (error) throw fail("vehiclePlate", error.code);
    return ((data ?? []) as { id: string; branch_id: string }[])[0] ?? null;
  };
  const existing = await find();
  if (existing) return existing.branch_id === branchId ? { ok: true, id: existing.id } : { ok: false, error: "otherBranch" };
  const branch = await client.from("branches").select("id").eq("id", branchId).maybeSingle();
  if (branch.error) throw fail("branch", branch.error.code);
  if (!branch.data) return { ok: false, error: "branch" };
  const { data, error } = await client.from("vehicles").insert({ plate_number: plate, branch_id: branchId }).select("id").single();
  if (error?.code === "23505") {
    const raced = await find();
    if (raced) return raced.branch_id === branchId ? { ok: true, id: raced.id } : { ok: false, error: "otherBranch" };
  }
  if (error?.code === "23514") return { ok: false, error: "plate" };
  if (error || !data) throw fail("vehicleCreate", error?.code);
  return { ok: true, id: (data as { id: string }).id };
}
