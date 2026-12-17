import { riyadhDateKey } from "../reports/model";
import { tripDistanceKm, type MyTrip, type TripAssignment } from "../trips/model";

/**
 * Driver dashboard and vehicle page (pure). User decisions 2026-12-10:
 * a vehicle is assigned to the Driver per trip (from an Admin task, from a
 * Maintenance Supervisor's card transport task, or chosen by the Driver from
 * their branch at the start), and Driver trips record odometer readings.
 *
 * Definitions shown on the dashboard:
 *   assigned  — open tasks assigned to the Driver that carry a vehicle;
 *   ongoing   — the Driver's open trips (at most one);
 *   completed — the Driver's trips that ended today (Asia/Riyadh);
 *   distance  — the odometer distance of those trips (trips without both
 *               readings, e.g. ended by a card stage change, add nothing).
 */

export type DriverSummary = Readonly<{
  assigned: number;
  ongoing: number;
  completedToday: number;
  distanceTodayKm: number;
  current: MyTrip | null;
  /** Latest completed trips, newest first. */
  history: MyTrip[];
}>;

export const HISTORY_SIZE = 5;

/** Trips per batch in the dashboard's trip card (the ongoing trip counts in the first batch). */
export const DASHBOARD_TRIPS = 5;

/** Riyadh calendar day of `now` as an ISO interval [start, end), for "ended today". */
export function riyadhToday(now: number): { start: string; end: string } {
  const start = Date.parse(`${riyadhDateKey(now)}T00:00:00+03:00`);
  return { start: new Date(start).toISOString(), end: new Date(start + 86_400_000).toISOString() };
}

export function driverSummary(trips: readonly MyTrip[], assignments: readonly TripAssignment[], now: number): DriverSummary {
  const own = trips.filter((trip) => trip.isMine);
  const today = riyadhDateKey(now);
  const completed = own.filter((trip) => trip.endedAt !== null);
  const endedToday = completed.filter((trip) => riyadhDateKey(Date.parse(trip.endedAt as string)) === today);
  return {
    assigned: assignments.length,
    ongoing: own.filter((trip) => trip.endedAt === null).length,
    completedToday: endedToday.length,
    distanceTodayKm: endedToday.reduce((sum, trip) => sum + (tripDistanceKm(trip) ?? 0), 0),
    current: own.find((trip) => trip.endedAt === null) ?? null,
    history: [...completed].sort((a, b) => Date.parse(b.endedAt as string) - Date.parse(a.endedAt as string)).slice(0, HISTORY_SIZE),
  };
}

export const VEHICLE_SOURCES = ["trip", "task", "last"] as const;
export type VehicleSource = (typeof VEHICLE_SOURCES)[number];

/**
 * Which vehicle the "Vehicle" page shows: the ongoing trip's vehicle, else the
 * vehicle of the oldest open task assigned to the Driver, else the vehicle of
 * the Driver's latest trip. Null when none applies.
 */
export function currentVehicle(trips: readonly MyTrip[], assignments: readonly TripAssignment[]): { vehicleId: string; source: VehicleSource; taskId: string | null } | null {
  const own = trips.filter((trip) => trip.isMine && trip.vehicleId !== null);
  const open = own.find((trip) => trip.endedAt === null);
  if (open) return { vehicleId: open.vehicleId as string, source: "trip", taskId: open.assignedTaskId };
  if (assignments.length > 0) return { vehicleId: assignments[0].vehicleId, source: "task", taskId: assignments[0].taskId };
  const latest = [...own].sort((a, b) => Date.parse(b.startedAt ?? "") - Date.parse(a.startedAt ?? ""))[0];
  return latest ? { vehicleId: latest.vehicleId as string, source: "last", taskId: null } : null;
}
