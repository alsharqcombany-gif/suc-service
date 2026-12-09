/**
 * My Trips (pure): trip status, distance/ETA, filtering.
 *
 * Status (user request, 2026-12-06, from the Maintenance Officer prototype):
 *   completed — the trip has ended;
 *   stopped   — open, and the traveler's device is holding a stop;
 *   late      — open, past the expected arrival time entered at the start;
 *   active    — any other open trip.
 * A trip without an expected arrival is never "late" (no other delay
 * definition exists; see docs/OPEN_QUESTIONS.md).
 */

export const TRIP_STATUSES = ["active", "late", "stopped", "completed"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

export function tripStatus(trip: Readonly<{ endedAt: string | null; expectedArrivalAt: string | null }>, stopped: boolean, now: number): TripStatus {
  if (trip.endedAt !== null) return "completed";
  if (stopped) return "stopped";
  if (trip.expectedArrivalAt !== null && Date.parse(trip.expectedArrivalAt) < now) return "late";
  return "active";
}

/** Estimated arrival from the remaining distance and the current speed; null when not moving. */
export function estimateArrival(remainingM: number | null, speedMps: number | null, now: number): string | null {
  if (remainingM === null || speedMps === null || speedMps < 1) return null;
  return new Date(now + (remainingM / speedMps) * 1000).toISOString();
}

export type MyTrip = Readonly<{
  id: string;
  number: number;
  travelerId: string;
  traveler: string;
  isMine: boolean;
  plate: string | null;
  vehicleDescription: string | null;
  vehicleStatus: string | null;
  cardId: string | null;
  cardNumber: number | null;
  origin: string | null;
  destination: string | null;
  branchId: string | null;
  branchName: string | null;
  startedAt: string | null;
  endedAt: string | null;
  expectedArrivalAt: string | null;
  status: TripStatus;
  remainingM: number | null;
  speedMps: number | null;
  estimatedArrivalAt: string | null;
}>;

export type TripFilters = Readonly<{ query: string; status: string; branchId: string }>;

export function filterTrips(trips: readonly MyTrip[], filters: TripFilters): MyTrip[] {
  const query = filters.query.trim().toLowerCase();
  return trips.filter((trip) =>
    (!query || [trip.plate, trip.traveler, trip.vehicleDescription, trip.origin, trip.destination, `TR-${trip.number}`, trip.cardNumber ? `MC-${trip.cardNumber}` : null]
      .filter(Boolean).join(" ").toLowerCase().includes(query))
    && (!filters.status || trip.status === filters.status)
    && (!filters.branchId || trip.branchId === filters.branchId));
}

export type TripStats = Readonly<{ active: number; late: number; onRoad: number; completed: number }>;

export function tripStats(trips: readonly MyTrip[]): TripStats {
  const count = (status: TripStatus) => trips.filter((trip) => trip.status === status).length;
  const open = trips.filter((trip) => trip.status !== "completed");
  return {
    active: count("active"),
    late: count("late"),
    onRoad: new Set(open.map((trip) => trip.plate ?? `traveler:${trip.travelerId}`)).size,
    completed: count("completed"),
  };
}

/** `datetime-local` (Saudi time, UTC+3) for the expected arrival; must be in the future. */
export function parseExpectedArrival(value: unknown, now: number): string | null | undefined {
  if (typeof value !== "string" || value.trim() === "") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const [, y, m, d, hh, mm] = match.map(Number);
  const ms = Date.UTC(y, m - 1, d, hh - 3, mm);
  if (!Number.isFinite(ms) || ms <= now || ms > now + 7 * 24 * 3_600_000) return undefined;
  return new Date(ms).toISOString();
}

/**
 * Which trips and links an account gets on My Trips: accounts that manage
 * maintenance cards see their supervised vehicles' trips; others (Worker)
 * see only their own trips, may link any vehicle, and never a card.
 */
export function tripScopeOf(permissions: readonly string[]): "supervised" | "own" {
  return permissions.includes("maintenance:manage") ? "supervised" : "own";
}
