import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePlate, plateKey } from "./plate";

type PlateRow = Readonly<{ id: string; branch_id: string; plate_number: string }>;

/**
 * The registered vehicle with this plate, however it was spelled when registered ("4321 د م ر", "دمر 4321"),
 * so the segmented field never registers a second vehicle for it. The exact spelling wins, then `branchId`'s vehicle.
 */
export async function findVehicleByPlate(
  client: SupabaseClient,
  plate: string,
  branchId: string | null,
  fail: (operation: string, code: string | undefined) => Error,
): Promise<PlateRow | null> {
  const parts = parsePlate(plate);
  const pattern = parts ? `%${parts.digits}%` : plate.replace(/[\\%_]/g, (match) => `\\${match}`);
  const { data, error } = await client.from("vehicles").select("id,branch_id,plate_number").ilike("plate_number", pattern).order("plate_number").limit(1000);
  if (error) throw fail("vehiclePlate", error.code);
  const rows = ((data ?? []) as PlateRow[]).filter((row) => plateKey(row.plate_number) === plateKey(plate));
  return rows.find((row) => row.plate_number.toUpperCase() === plate.toUpperCase()) ?? rows.find((row) => row.branch_id === branchId) ?? rows[0] ?? null;
}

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
  const find = () => findVehicleByPlate(client, plate, branchId, fail);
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
