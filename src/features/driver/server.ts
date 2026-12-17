import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Actor } from "@/features/maintenance/server";
import { displayNames } from "@/features/tracking/server";
import { latestOwnVehicleTrip, loadDriverSummaryTrips, loadMyTrips, TripsStoreError, type MyTripsData } from "@/features/trips/server";
import { currentVehicle, DASHBOARD_TRIPS, driverSummary, HISTORY_SIZE, riyadhToday, type DriverSummary, type VehicleSource } from "./model";

/**
 * Driver dashboard and "Vehicle" page (2026-12-10). Both read only the
 * Driver's own trips and own open assigned tasks (through `loadMyTrips` in
 * the "driver" scope). Callers authorize `trips:own` first.
 */

export type DriverOverview = Readonly<{ summary: DriverSummary; data: MyTripsData }>;

/**
 * The trip card lists the ongoing trip, then ended trips page by page (2026-12-17); the summary
 * reads only the trips it counts (open, ended today, the latest ended), not the whole log.
 */
export async function loadDriverOverview(actor: Actor, branchId: string | null, now: number = Date.now()): Promise<DriverOverview> {
  const today = riyadhToday(now);
  const [data, ended] = await Promise.all([
    loadMyTrips(actor, now, "driver", branchId, { query: "", status: "completed", branchId: "" }, DASHBOARD_TRIPS, true),
    loadDriverSummaryTrips(actor, now, today.start, today.end, HISTORY_SIZE),
  ]);
  return { summary: driverSummary([...data.open, ...ended], data.start.assignments, now), data };
}

export type DriverVehicle = Readonly<{
  source: VehicleSource;
  /** The open task the vehicle comes from ("task"), or the task the ongoing trip serves ("trip"). */
  taskId: string | null;
  plate: string;
  description: string | null;
  status: string;
  branch: string | null;
  supervisor: string | null;
  /** Highest odometer recorded on any trip of this vehicle; null when none was recorded. */
  lastOdometerKm: number | null;
  /** Start of the Driver's latest trip with this vehicle. */
  lastTripAt: string | null;
}>;

type VehicleRow = { plate_number: string; description: string | null; status: string; supervisor_id: string | null; branch: { name: string } | null };
type ReadingRow = { start_odometer_km: number | string | null; end_odometer_km: number | string | null };

/**
 * The vehicle shown to the Driver (see `currentVehicle`) with its details.
 * Only a vehicle linked to the Driver's own trip or open task is ever read.
 */
export async function loadDriverVehicle(actor: Actor, branchId: string | null, now: number = Date.now()): Promise<DriverVehicle | null> {
  const data = await loadMyTrips(actor, now, "driver", branchId, undefined, 0);
  // The ongoing trip's vehicle, else the oldest open task's (`currentVehicle`), else the latest trip's.
  const fromOpen = currentVehicle(data.open, data.start.assignments);
  const latest = fromOpen ? null : await latestOwnVehicleTrip(actor, null);
  const chosen = fromOpen ?? (latest ? { vehicleId: latest.vehicleId, source: "last" as const, taskId: null } : null);
  if (!chosen) return null;
  const client = createSupabaseAdminClient();
  const [vehicle, readings, lastTrip] = await Promise.all([
    client.from("vehicles").select("plate_number,description,status,supervisor_id,branch:branches(name)").eq("id", chosen.vehicleId).maybeSingle(),
    client.from("trips").select("start_odometer_km,end_odometer_km").eq("vehicle_id", chosen.vehicleId)
      .or("start_odometer_km.not.is.null,end_odometer_km.not.is.null").order("created_at", { ascending: false }).limit(50),
    latest && latest.vehicleId === chosen.vehicleId ? Promise.resolve(latest) : latestOwnVehicleTrip(actor, chosen.vehicleId),
  ]);
  if (vehicle.error) throw new TripsStoreError("driverVehicle", vehicle.error.code);
  if (readings.error) throw new TripsStoreError("driverReadings", readings.error.code);
  const row = vehicle.data as unknown as VehicleRow | null;
  if (!row) return null;
  const values = ((readings.data ?? []) as ReadingRow[])
    .flatMap((reading) => [reading.start_odometer_km, reading.end_odometer_km])
    .filter((value): value is number | string => value !== null)
    .map(Number);
  const supervisor = row.supervisor_id ? (await displayNames(client, [row.supervisor_id])).get(row.supervisor_id)?.name ?? null : null;
  return {
    source: chosen.source,
    taskId: chosen.taskId,
    plate: row.plate_number,
    description: row.description,
    status: row.status,
    branch: row.branch?.name ?? null,
    supervisor,
    lastOdometerKm: values.length ? Math.max(...values) : null,
    lastTripAt: lastTrip?.startedAt ?? null,
  };
}
