import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseLastService, serviceOf, sortServices, type ServiceError, type ServiceSettings, type VehicleService } from "./model";

/**
 * Periodic service by the odometer: server-only tables `vehicle_service_settings` and `vehicle_services` (migration
 * 20261229150000). Callers authorize first and give only vehicles in their scope.
 */

class ServiceStoreError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`vehicle service ${operation} failed (${code ?? "unknown"})`);
    this.name = "ServiceStoreError";
  }
}

export function reportServiceError(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `vehicle-service:${source}`, errorName: error instanceof Error ? error.name : "unknown", message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

export async function loadServiceSettings(): Promise<ServiceSettings> {
  const { data, error } = await createSupabaseAdminClient().from("vehicle_service_settings").select("interval_km,lead_km").single();
  if (error) throw new ServiceStoreError("settings", error.code);
  return { intervalKm: data.interval_km as number, leadKm: data.lead_km as number };
}

export async function saveServiceSettings(adminId: string, settings: ServiceSettings): Promise<void> {
  const { error } = await createSupabaseAdminClient().from("vehicle_service_settings").update({ interval_km: settings.intervalKm, lead_km: settings.leadKm, updated_by: adminId, updated_at: new Date().toISOString() }).eq("id", true);
  if (error) throw new ServiceStoreError("saveSettings", error.code);
}

type StateRow = { vehicle_id: string; last_km: number | null; current_km: number | null };

async function readStates(vehicleIds: readonly string[]): Promise<StateRow[]> {
  // In parts: one answer holds at most 1,000 rows.
  const parts = Array.from({ length: Math.ceil(vehicleIds.length / 500) }, (_, index) => vehicleIds.slice(index * 500, (index + 1) * 500));
  const answers = await Promise.all(parts.map((part) => createSupabaseAdminClient().rpc("vehicle_service_state", { p_vehicle_ids: part })));
  return answers.flatMap(({ data, error }) => {
    if (error) throw new ServiceStoreError("state", error.code);
    return (data ?? []) as StateRow[];
  });
}

/** Where each of these vehicles stands, what needs attention first. */
export async function listVehicleServices(vehicles: readonly Readonly<{ id: string; plate: string }>[]): Promise<VehicleService[]> {
  const [settings, rows] = await Promise.all([loadServiceSettings(), readStates(vehicles.map((vehicle) => vehicle.id))]);
  const states = new Map(rows.map((row) => [row.vehicle_id, row]));
  return sortServices(vehicles.map(({ id, plate }) => {
    const row = states.get(id);
    return serviceOf({ vehicleId: id, plate, lastKm: row?.last_km ?? null, currentKm: row?.current_km ?? null }, settings);
  }));
}

/** The odometer at the vehicle's last periodic service, entered by hand: the count and its reminders start from it. */
export async function setLastService(actorId: string, vehicleId: string, typed: unknown): Promise<{ ok: true } | { ok: false; error: ServiceError }> {
  const [state] = await readStates([vehicleId]);
  const km = parseLastService(typed, state?.current_km ?? null);
  if (!km.ok) return km;
  const { error } = await createSupabaseAdminClient().from("vehicle_services").upsert({ vehicle_id: vehicleId, last_km: km.value, last_at: new Date().toISOString(), card_id: null, set_by: actorId, reminded: 0 });
  if (error) throw new ServiceStoreError("set", error.code);
  return { ok: true };
}
