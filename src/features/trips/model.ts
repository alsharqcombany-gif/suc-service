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
  vehicleId: string | null;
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
  /** Odometer at departure / arrival (Driver trips, 2026-12-10); null when not recorded. */
  startOdometerKm: number | null;
  endOdometerKm: number | null;
  /** The assigned task this trip serves, if it was started from one. */
  assignedTaskId: string | null;
  /** Trip reason (Driver trips since 2026-12-12); null for other trips. `purposeNote` is the written reason for "other". */
  purpose: TripPurpose | null;
  purposeNote: string | null;
  /** The reason for "other" when it was recorded (2026-12-30): signed, short-lived. */
  purposeVoiceUrl?: string | null;
  /** The recording's file was deleted after 90 days. */
  purposeVoiceGone?: boolean;
  status: TripStatus;
  remainingM: number | null;
  speedMps: number | null;
  estimatedArrivalAt: string | null;
}>;

/** An open task assigned to the Driver that carries a vehicle: a trip can be started from it. */
export type TripAssignment = Readonly<{
  taskId: string;
  description: string;
  vehicleId: string;
  plate: string | null;
  vehicleDescription: string | null;
  cardNumber: number | null;
  /** Its trip may start now (`taskTripReady`); the start form offers only these. */
  canStart: boolean;
}>;

/**
 * Whether the trip of an open assigned task may start now: not while the responsible person's shift has not
 * begun (the backup person may step in), and by nobody before its start time (2026-12-22).
 */
export function taskTripReady(task: Readonly<{ status: string; assignee_id: string; awaits_shift: boolean; scheduled_at: string | null }>, userId: string, now: number): boolean {
  if (task.awaits_shift && task.assignee_id === userId) return false;
  return !(task.status === "new" && task.scheduled_at !== null && Date.parse(task.scheduled_at) > now);
}

export type TripFilters = Readonly<{ query: string; status: string; branchId: string }>;

export const NO_TRIP_FILTERS: TripFilters = { query: "", status: "", branchId: "" };

/** Whether a trip passes the My Trips filters (text over its shown fields, status, branch). */
export function tripMatches(trip: MyTrip, filters: TripFilters): boolean {
  const query = filters.query.trim().toLowerCase();
  return (!query || [trip.plate, trip.traveler, trip.vehicleDescription, trip.origin, trip.destination, `TR-${trip.number}`, trip.cardNumber ? `MC-${trip.cardNumber}` : null]
    .filter(Boolean).join(" ").toLowerCase().includes(query))
    && (!filters.status || trip.status === filters.status)
    && (!filters.branchId || trip.branchId === filters.branchId);
}

export function filterTrips(trips: readonly MyTrip[], filters: TripFilters): MyTrip[] {
  return trips.filter((trip) => tripMatches(trip, filters));
}

/**
 * Whether the filters need the built trip (traveler name, computed status, vehicle branch) rather
 * than a plain SQL condition: "completed" is exactly "ended", every other status needs tracking data.
 */
export function needsTripScan(filters: TripFilters): boolean {
  return filters.query.trim() !== "" || filters.branchId !== "" || (filters.status !== "" && filters.status !== "completed");
}

/** Trips per page on the trip lists (server paging, 2026-12-17). */
export const TRIP_PAGE_SIZE = 20;

/** Keyset position in a trip list: `created_at|id` of the last trip read. */
export const TRIP_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export type TripStats = Readonly<{ active: number; late: number; onRoad: number; completed: number }>;

/** `tripStats` from the open trips alone and the number of ended trips (paged lists, 2026-12-17). */
export function tripStatsOf(open: readonly MyTrip[], completed: number): TripStats {
  return { ...tripStats(open.filter((trip) => trip.status !== "completed")), completed };
}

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A trip destination as sent by a start form, validated in shape only (the server checks it exists / is in region). */
export type ParsedTripDestination =
  | Readonly<{ type: "branch" | "center"; id: string }>
  | Readonly<{ type: "point"; lat: number; lng: number; name: string }>;

export const DESTINATION_NAME_MAX = 200;

/**
 * A geofenced branch/workshop `{ type, id }`, or (Driver, 2026-12-10) a place
 * picked on the map `{ type: "point", lat, lng, name }` with a required name.
 * Returns null when malformed.
 */
export function parseTripDestination(value: unknown): ParsedTripDestination | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  if (source.type === "branch" || source.type === "center") {
    return typeof source.id === "string" && UUID.test(source.id) ? { type: source.type, id: source.id.toLowerCase() } : null;
  }
  if (source.type !== "point") return null;
  const { lat, lng } = source;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const name = typeof source.name === "string" ? source.name.replace(/\s+/g, " ").trim() : "";
  if (name.length < 1 || name.length > DESTINATION_NAME_MAX) return null;
  return { type: "point", lat, lng, name };
}

/**
 * Which trips and links an account gets on My Trips: accounts that manage
 * maintenance cards see their supervised vehicles' trips; others (Worker)
 * see only their own trips, may link any vehicle, and never a card.
 *
 * Driver (user decisions 2026-12-10): own trips only; a vehicle is required,
 * either typed by plate (registered in the Driver's branch when unknown) or
 * the vehicle of a task assigned to them (which may also carry a maintenance
 * card); odometer readings are required at departure and arrival; the
 * destination may be a place picked on the map.
 */
export type TripScopeKind = "supervised" | "own" | "driver";

export function tripScopeOf(permissions: readonly string[], role?: string | null): TripScopeKind {
  if (permissions.includes("maintenance:manage")) return "supervised";
  return role === "driver" ? "driver" : "own";
}

/** Whether trips in this scope need a vehicle and odometer readings. */
export function requiresOdometer(scope: TripScopeKind): boolean {
  return scope === "driver";
}

export const ODOMETER_MAX_KM = 9_999_999;

/**
 * Trip reason (سبب الرحلة, user decision 2026-12-12): required for Driver
 * trips, from this list or "other" with a written reason. Same list as the
 * SQL CHECK `trips_purpose_check` (migration 20261212140000).
 */
export const TRIP_PURPOSES = ["client_delivery", "client_pickup", "branch_transfer", "to_workshop", "from_workshop", "fuel_wash", "errand", "other"] as const;
export type TripPurpose = (typeof TRIP_PURPOSES)[number];
/**
 * The reasons a new trip offers: "transfer between branches" does not exist in the work (user decision 2026-12-30).
 * It stays in the list above for the trips already recorded with it and for those stored on a phone before the change.
 */
export type OfferedTripPurpose = Exclude<TripPurpose, "branch_transfer">;
export const OFFERED_TRIP_PURPOSES = TRIP_PURPOSES.filter((purpose): purpose is OfferedTripPurpose => purpose !== "branch_transfer");
export const PURPOSE_NOTE_MIN = 2;
export const PURPOSE_NOTE_MAX = 200;

/**
 * The chosen reason and, for "other" only, its written text (trimmed, spaces collapsed); null when invalid.
 * `recorded`: the reason was spoken (user request 2026-12-30), and the recording takes the text's place.
 */
export function parseTripPurpose(purpose: unknown, note: unknown, recorded = false): { purpose: TripPurpose; note: string | null } | null {
  if (!(TRIP_PURPOSES as readonly unknown[]).includes(purpose)) return null;
  if (purpose !== "other") return { purpose: purpose as TripPurpose, note: null };
  if (recorded) return { purpose: "other", note: null };
  const text = (typeof note === "string" ? note.trim() : "").replace(/\s+/g, " ");
  return text.length < PURPOSE_NOTE_MIN || text.length > PURPOSE_NOTE_MAX ? null : { purpose: "other", note: text };
}

/** A whole-kilometre odometer reading (0–9,999,999); null when empty, undefined when invalid. */
export function parseOdometer(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[,\u066C\s]/g, "") : null;
  if (text === null) return undefined;
  if (text === "") return null;
  if (!/^\d{1,7}$/.test(text)) return undefined;
  const km = Number(text);
  return km <= ODOMETER_MAX_KM ? km : undefined;
}

/** Distance driven on one trip from its odometer readings; null when either is missing. */
export function tripDistanceKm(trip: Readonly<{ startOdometerKm: number | null; endOdometerKm: number | null }>): number | null {
  return trip.startOdometerKm !== null && trip.endOdometerKm !== null ? Math.max(0, trip.endOdometerKm - trip.startOdometerKm) : null;
}
