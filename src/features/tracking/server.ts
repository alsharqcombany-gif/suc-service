import type { TripPurpose } from "@/features/trips/model";
import { isActiveTaskRefusal } from "@/features/availability/server";
import "server-only";
import { eventNow, syncContext } from "@/features/offline/context";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inChunks } from "@/lib/supabase/in-chunks";
import { signFiles } from "@/lib/supabase/signed-files";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { monitorsTraveler, resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import type { SystemRoleKey, TravelerRole } from "@/lib/roles";
import { TRACKING_CONFIG } from "./config";
import { speedLimits } from "./speed-limits";
import { initialState, liveStatus, processReport, type DeviceStatus, type EngineState, type EventKind, type LiveStatus, type LocationError, type PlannedRoute, type TrackingEvent, type Zone } from "./engine";
import { cleanTrackWithStats, distanceM, isInServiceRegion, type LatLng, type TrackStats } from "./geo";
import { pathDistanceM, resolveHistoryMonth, routeRetention, type HistoryMonth, type HistoryTrip } from "./history";
import { todayWindow, type ReportPayload, type ZoneInput } from "./model";
import { accountLabel, accountPhone } from "@/features/auth/display-name";
import { loadAccounts } from "@/features/auth/account-directory";
import { readAll } from "@/lib/supabase/read-all";

/**
 * Field-tracking storage. The tables are server-only (see
 * supabase/migrations/20261206130000_supervisor_tracking.sql): callers must
 * authorize the permission first; this module then uses the service role so
 * detection always runs here and cannot be skipped by a client.
 */

/**
 * The travelers (by role) a monitoring reader sees (`travelerRolesFor`, user decision 2026-12-22):
 * Drivers for the Applications Department, Maintenance Supervisors and Workers for Follow-up, all
 * of them for Admin and Developer. Every monitoring read and write below takes one and never
 * returns or changes a record outside it. Trip rows are matched on `trips.traveler_role` (set by
 * the database when the trip is created); a person on the current role of their account.
 */
export type TravelerScope = readonly TravelerRole[];

/** Whether this account's current role is one the scope monitors. Read uncached (an authorization check). */
export async function personInScope(client: SupabaseClient, userId: string, scope: TravelerScope): Promise<boolean> {
  if (scope.length === 0) return false;
  const [account] = await loadAccounts(client, { ids: [userId] }).catch((error: { code?: string }) => { throw new TrackingStoreError("scopePerson", error.code); });
  return Boolean(account) && monitorsTraveler(scope, resolveRoleFromAppMetadata(account.app_metadata));
}

export class TrackingStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`tracking ${operation} failed (${code ?? "unknown"})`);
    this.name = "TrackingStoreError";
    this.code = code;
  }
}

export function reportTrackingError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `tracking:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type StateRow = {
  user_id: string;
  status: DeviceStatus;
  status_at: string;
  last_latitude: number | string | null;
  last_longitude: number | string | null;
  last_accuracy_m: number | string | null;
  last_recorded_at: string | null;
  last_seen_at: string | null;
  last_fix_at: string | null;
  last_fix_accuracy_m: number | string | null;
  last_moved_at: string | null;
  last_location_error: LocationError | null;
  last_location_error_at: string | null;
  failed_fix_attempts: number | null;
  anchor_latitude: number | string | null;
  anchor_longitude: number | string | null;
  anchor_started_at: string | null;
  anchor_last_at: string | null;
  stop_started_at: string | null;
  long_stop_alerted: boolean;
  inside_zones: string[];
  deviated: boolean;
  version: number;
};

const num = (value: number | string | null): number | null => (value === null ? null : Number(value));
const ms = (value: string | null): number | null => (value === null ? null : Date.parse(value));
const iso = (value: number | null): string | null => (value === null ? null : new Date(value).toISOString());

function toEngineState(row: StateRow): EngineState {
  const lastLat = num(row.last_latitude);
  const lastLng = num(row.last_longitude);
  const lastAt = ms(row.last_recorded_at);
  const anchorLat = num(row.anchor_latitude);
  const anchorLng = num(row.anchor_longitude);
  const anchorStart = ms(row.anchor_started_at);
  const anchorLast = ms(row.anchor_last_at);
  return {
    status: row.status,
    statusAt: Date.parse(row.status_at),
    last: lastLat !== null && lastLng !== null && lastAt !== null ? { lat: lastLat, lng: lastLng, accuracyM: num(row.last_accuracy_m), recordedAt: lastAt } : null,
    lastSeenAt: ms(row.last_seen_at),
    lastFixAt: ms(row.last_fix_at),
    lastFixAccuracyM: num(row.last_fix_accuracy_m),
    lastMovedAt: ms(row.last_moved_at),
    lastError: row.last_location_error !== null && row.last_location_error_at !== null
      ? { kind: row.last_location_error, at: Date.parse(row.last_location_error_at) }
      : null,
    failedAttempts: row.failed_fix_attempts ?? 0,
    anchor: anchorLat !== null && anchorLng !== null && anchorStart !== null && anchorLast !== null
      ? { lat: anchorLat, lng: anchorLng, startedAt: anchorStart, lastAt: anchorLast }
      : null,
    stopStartedAt: ms(row.stop_started_at),
    longStopAlerted: row.long_stop_alerted,
    insideZones: row.inside_zones ?? [],
    deviated: row.deviated,
  };
}

function stateColumns(state: EngineState) {
  return {
    status: state.status,
    status_at: new Date(state.statusAt).toISOString(),
    last_latitude: state.last?.lat ?? null,
    last_longitude: state.last?.lng ?? null,
    last_accuracy_m: state.last?.accuracyM ?? null,
    last_recorded_at: iso(state.last?.recordedAt ?? null),
    last_seen_at: iso(state.lastSeenAt),
    last_fix_at: iso(state.lastFixAt),
    last_fix_accuracy_m: state.lastFixAccuracyM,
    last_moved_at: iso(state.lastMovedAt),
    last_location_error: state.lastError?.kind ?? null,
    last_location_error_at: iso(state.lastError?.at ?? null),
    failed_fix_attempts: state.failedAttempts,
    anchor_latitude: state.anchor?.lat ?? null,
    anchor_longitude: state.anchor?.lng ?? null,
    anchor_started_at: iso(state.anchor?.startedAt ?? null),
    anchor_last_at: iso(state.anchor?.lastAt ?? null),
    stop_started_at: iso(state.stopStartedAt),
    long_stop_alerted: state.longStopAlerted,
    inside_zones: [...state.insideZones],
    deviated: state.deviated,
    updated_at: new Date().toISOString(),
  };
}

type ZoneRow = { id: string; name: string; latitude: number | string | null; longitude: number | string | null; geofence_radius_m: number | null; status?: string };

export type ZoneRecord = Readonly<{ type: Zone["type"]; id: string; name: string; lat: number | null; lng: number | null; radiusM: number | null; active: boolean }>;

export async function fetchZoneRecords(client: SupabaseClient): Promise<ZoneRecord[]> {
  const [branches, centers] = await Promise.all([
    client.from("branches").select("id,name,status,latitude,longitude,geofence_radius_m").order("name").limit(1000),
    client.from("maintenance_centers").select("id,name,latitude,longitude,geofence_radius_m").order("name").limit(1000),
  ]);
  if (branches.error) throw new TrackingStoreError("branches", branches.error.code);
  if (centers.error) throw new TrackingStoreError("centers", centers.error.code);
  const map = (type: Zone["type"]) => (row: ZoneRow): ZoneRecord => ({
    type,
    id: row.id,
    name: row.name,
    lat: num(row.latitude),
    lng: num(row.longitude),
    radiusM: row.geofence_radius_m,
    active: type === "center" || row.status !== "inactive",
  });
  return [...((branches.data ?? []) as ZoneRow[]).map(map("branch")), ...((centers.data ?? []) as ZoneRow[]).map(map("center"))];
}

/** Zones that take part in detection: a geofence is set and the branch is not deactivated. */
export function activeZones(records: readonly ZoneRecord[]): Zone[] {
  return records.flatMap((zone) => zone.active && zone.lat !== null && zone.lng !== null && zone.radiusM !== null
    ? [{ type: zone.type, id: zone.id, name: zone.name, lat: zone.lat, lng: zone.lng, radiusM: zone.radiusM }]
    : []);
}

type TripRow = {
  id: string;
  destination: string | null;
  started_at: string | null;
  origin_latitude: number | string | null;
  origin_longitude: number | string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
};

export type ActiveTrip = Readonly<{ id: string; destination: string | null; startedAt: string | null; route: PlannedRoute | null }>;

/** Whether this account is on a trip now. */
export async function hasOpenTrip(userId: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient().from("trips").select("id").eq("driver_id", userId).is("ended_at", null).limit(1);
  if (error) throw new TrackingStoreError("openTrip", error.code);
  return data.length > 0;
}

/** The person's open trip, or (`tripId`) the trip of theirs that points recorded without a connection belong to. */
export async function fetchActiveTrip(client: SupabaseClient, userId: string, tripId?: string): Promise<ActiveTrip | null> {
  const own = client
    .from("trips")
    .select("id,destination,started_at,origin_latitude,origin_longitude,destination_latitude,destination_longitude")
    .eq("driver_id", userId);
  const { data, error } = await (tripId ? own.eq("id", tripId) : own.is("ended_at", null)).maybeSingle();
  if (error) throw new TrackingStoreError("activeTrip", error.code);
  if (!data) return null;
  const row = data as TripRow;
  const start = [num(row.origin_latitude), num(row.origin_longitude)];
  const end = [num(row.destination_latitude), num(row.destination_longitude)];
  const route = start.every((v) => v !== null) && end.every((v) => v !== null)
    ? { tripId: row.id, start: { lat: start[0]!, lng: start[1]! }, end: { lat: end[0]!, lng: end[1]! } }
    : null;
  return { id: row.id, destination: row.destination, startedAt: row.started_at, route };
}

const STATE_COLUMNS = "user_id,status,status_at,last_latitude,last_longitude,last_accuracy_m,last_recorded_at,last_seen_at,last_fix_at,last_fix_accuracy_m,last_moved_at,last_location_error,last_location_error_at,failed_fix_attempts,anchor_latitude,anchor_longitude,anchor_started_at,anchor_last_at,stop_started_at,long_stop_alerted,inside_zones,deviated,version";

async function readState(client: SupabaseClient, userId: string): Promise<StateRow | null> {
  const { data, error } = await client.from("tracking_state").select(STATE_COLUMNS).eq("user_id", userId).maybeSingle();
  if (error) throw new TrackingStoreError("readState", error.code);
  return (data as StateRow | null) ?? null;
}

/** Writes the new state only if nobody else changed it since it was read. */
async function writeState(client: SupabaseClient, userId: string, previous: StateRow | null, state: EngineState): Promise<boolean> {
  if (previous === null) {
    const { error } = await client.from("tracking_state").insert({ user_id: userId, version: 1, ...stateColumns(state) });
    if (!error) return true;
    if (error.code === "23505") return false;
    throw new TrackingStoreError("insertState", error.code);
  }
  const { data, error } = await client
    .from("tracking_state")
    .update({ ...stateColumns(state), version: previous.version + 1 })
    .eq("user_id", userId)
    .eq("version", previous.version)
    .select("user_id");
  if (error) throw new TrackingStoreError("updateState", error.code);
  return (data ?? []).length === 1;
}

function eventRow(userId: string, event: TrackingEvent) {
  return {
    user_id: userId,
    trip_id: event.tripId,
    kind: event.kind,
    latitude: event.lat,
    longitude: event.lng,
    zone_type: event.zone?.type ?? null,
    zone_id: event.zone?.id ?? null,
    zone_name: event.zone?.name.slice(0, 200) ?? null,
    duration_s: event.durationS,
    distance_m: event.distanceM,
    occurred_at: new Date(event.at).toISOString(),
  };
}

export type IngestResult = Readonly<{ accepted: number; dropped: number; status: DeviceStatus; events: EventKind[] }>;

/** Stores a device report and runs detection. The caller has authorized `tracking:report` for `userId`. */
export async function ingestReport(userId: string, payload: ReportPayload, receivedAt: number, tripId?: string): Promise<IngestResult> {
  const client = createSupabaseAdminClient();
  const [zoneRecords, trip] = await Promise.all([fetchZoneRecords(client), fetchActiveTrip(client, userId, tripId)]);
  const zones = activeZones(zoneRecords);

  if (payload.points.length > 0) {
    const { error } = await client.from("location_reports").upsert(
      payload.points.map((point) => ({
        user_id: userId,
        trip_id: trip?.id ?? null,
        latitude: point.lat,
        longitude: point.lng,
        accuracy_m: point.accuracyM,
        speed_mps: point.speedMps,
        heading_deg: point.headingDeg,
        recorded_at: new Date(point.recordedAt).toISOString(),
      })),
      { onConflict: "user_id,recorded_at", ignoreDuplicates: true },
    );
    if (error) throw new TrackingStoreError("insertPoints", error.code);
  }

  // Optimistic concurrency: re-read and re-run detection if another request won.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await readState(client, userId);
    const previous = row ? toEngineState(row) : initialState(receivedAt);
    const { state, events } = processReport(previous, { points: payload.points, status: payload.status, health: payload.health, receivedAt }, { zones, route: trip?.route ?? null });
    if (!(await writeState(client, userId, row, state))) continue;
    if (events.length > 0) {
      const { error } = await client.from("tracking_events").insert(events.map((event) => eventRow(userId, event)));
      if (error) reportTrackingError("insertEvents", new TrackingStoreError("insertEvents", error.code));
    }
    // Old points are purged by the daily batched database job `suc-gps-retention`, not on this request path.
    return { accepted: payload.points.length, dropped: payload.dropped, status: state.status, events: events.map((event) => event.kind) };
  }
  throw new TrackingStoreError("stateConflict", "40001");
}

// ── Trips ───────────────────────────────────────────────────────────────────

/** Recorded trip reasons (migration 20261230190000), served through short-lived signed URLs. */
export const TRIP_VOICE_BUCKET = "worker-work-voice";
export const TRIP_VOICE_SECONDS = 300;

/** Reads trips with their recorded reason; before migration 20261230190000 (no such column yet) again without it. */
export async function withPurposeVoice<T extends { error: { code?: string } | null }>(query: (voice: string) => PromiseLike<T>): Promise<T> {
  const result = await query(",purpose_voice_path");
  return result.error?.code === "42703" ? query("") : result;
}

export type TripError = "invalid" | "noGeofence" | "alreadyActive" | "activeTask" | "outsideRegion" | "failed";

/** Where a started trip goes: a geofenced branch or workshop, or (Driver) a named place picked on the map. */
export type TripDestination =
  | Readonly<{ type: Zone["type"]; id: string }>
  | Readonly<{ type: "point"; lat: number; lng: number; name: string }>;

/**
 * Optional links for a trip (My Trips): the vehicle moved, the maintenance
 * card it serves, and the expected arrival. Callers validate the scope.
 */
export type TripLinks = Readonly<{
  vehicleId: string | null;
  cardId: string | null;
  expectedArrivalAt: string | null;
  /** Driver trips (2026-12-10): the odometer at departure and the assigned task the trip serves. */
  startOdometerKm?: number | null;
  assignedTaskId?: string | null;
  /** Driver trips (2026-12-12): the trip reason, and the written reason for "other". */
  purpose?: string | null;
  purposeNote?: string | null;
  /** The stored recording of the reason for "other" (2026-12-30). */
  purposeVoice?: Readonly<{ path: string; contentType: string; size: number }> | null;
  /** The trip's id when it was started on the device without a connection. */
  tripId?: string;
}>;

export async function startTrip(userId: string, destination: TripDestination, origin: LatLng, links?: TripLinks): Promise<{ ok: true; tripNumber: number | null } | { ok: false; error: TripError }> {
  if (!isInServiceRegion(origin)) return { ok: false, error: "outsideRegion" };
  const client = createSupabaseAdminClient();
  const zones = activeZones(await fetchZoneRecords(client));
  let target: { name: string; lat: number; lng: number; branchId: string | null; centerId: string | null };
  if (destination.type === "point") {
    // A place picked on the map (Driver): no geofence; the route line still ends here. Callers check the region first.
    if (!isInServiceRegion(destination)) return { ok: false, error: "invalid" };
    target = { name: destination.name, lat: Math.round(destination.lat * 1e6) / 1e6, lng: Math.round(destination.lng * 1e6) / 1e6, branchId: null, centerId: null };
  } else {
    const zone = zones.find((candidate) => candidate.type === destination.type && candidate.id === destination.id);
    if (!zone) return { ok: false, error: "noGeofence" };
    target = { name: zone.name, lat: zone.lat, lng: zone.lng, branchId: destination.type === "branch" ? zone.id : null, centerId: destination.type === "center" ? zone.id : null };
  }
  // The start is named after the geofence the traveler is in, if any.
  const startZone = zones.find((candidate) => distanceM(origin, candidate) <= candidate.radiusM);
  const { data, error } = await client.from("trips").insert({
    driver_id: userId,
    vehicle_id: links?.vehicleId ?? null,
    maintenance_card_id: links?.cardId ?? null,
    expected_arrival_at: links?.expectedArrivalAt ?? null,
    start_odometer_km: links?.startOdometerKm ?? null,
    assigned_task_id: links?.assignedTaskId ?? null,
    // Only sent when set, so non-Driver trips do not depend on the 20261212140000 columns.
    ...(links?.purpose ? { purpose: links.purpose, purpose_note: links.purposeNote ?? null } : {}),
    ...(links?.purposeVoice ? { purpose_voice_path: links.purposeVoice.path, purpose_voice_content_type: links.purposeVoice.contentType, purpose_voice_size_bytes: links.purposeVoice.size } : {}),
    ...(links?.tripId ? { id: links.tripId } : {}),
    ...(syncContext()?.late ? { created_at: new Date(eventNow()).toISOString() } : {}),
    branch_id: target.branchId,
    origin: startZone ? startZone.name.slice(0, 200) : null,
    destination: target.name.slice(0, 200),
    started_at: new Date(eventNow()).toISOString(),
    origin_latitude: Math.round(origin.lat * 1e6) / 1e6,
    origin_longitude: Math.round(origin.lng * 1e6) / 1e6,
    destination_latitude: target.lat,
    destination_longitude: target.lng,
    destination_branch_id: target.branchId,
    destination_center_id: target.centerId,
  }).select("trip_number").single();
  if (error?.code === "23505") return { ok: false, error: "alreadyActive" };
  // Another task is active (Worker, Driver): the database allows only the trip of that task.
  if (isActiveTaskRefusal(error)) return { ok: false, error: "activeTask" };
  if (error) throw new TrackingStoreError("startTrip", error.code);
  const tripNumber = (data as { trip_number: number | string | null } | null)?.trip_number;
  return { ok: true, tripNumber: tripNumber === null || tripNumber === undefined ? null : Number(tripNumber) };
}

/** Where an automatic (card-driven) trip goes; `id` null = no workshop chosen yet. */
export type LinkedTripTarget = Readonly<{ type: Zone["type"]; id: string | null; name: string }>;

/**
 * Opens a trip for a maintenance card without the traveler pressing "start"
 * (the card entered a transit stage). The destination point is used when that
 * branch/workshop has a geofence; otherwise only its name is stored (no route
 * deviation). The start is the traveler's last tracked location, if any.
 */
export async function startLinkedTrip(userId: string, target: LinkedTripTarget, links: TripLinks): Promise<{ ok: true; tripNumber: number | null } | { ok: false; error: "alreadyActive" }> {
  const client = createSupabaseAdminClient();
  const [zoneRecords, state] = await Promise.all([
    fetchZoneRecords(client),
    client.from("tracking_state").select("last_latitude,last_longitude").eq("user_id", userId).maybeSingle(),
  ]);
  if (state.error) throw new TrackingStoreError("linkedTripState", state.error.code);
  const zones = activeZones(zoneRecords);
  const zone = target.id ? zones.find((candidate) => candidate.type === target.type && candidate.id === target.id) : undefined;
  const last = state.data as { last_latitude: number | string | null; last_longitude: number | string | null } | null;
  const lat = num(last?.last_latitude ?? null);
  const lng = num(last?.last_longitude ?? null);
  const origin = lat !== null && lng !== null && isInServiceRegion({ lat, lng }) ? { lat, lng } : null;
  const startZone = origin ? zones.find((candidate) => distanceM(origin, candidate) <= candidate.radiusM) : undefined;
  const { data, error } = await client.from("trips").insert({
    driver_id: userId,
    vehicle_id: links.vehicleId,
    maintenance_card_id: links.cardId,
    expected_arrival_at: links.expectedArrivalAt,
    branch_id: target.type === "branch" ? target.id : null,
    origin: startZone ? startZone.name.slice(0, 200) : null,
    destination: (zone?.name ?? target.name).slice(0, 200),
    started_at: new Date().toISOString(),
    origin_latitude: origin ? Math.round(origin.lat * 1e6) / 1e6 : null,
    origin_longitude: origin ? Math.round(origin.lng * 1e6) / 1e6 : null,
    destination_latitude: zone?.lat ?? null,
    destination_longitude: zone?.lng ?? null,
    destination_branch_id: target.type === "branch" ? target.id : null,
    destination_center_id: target.type === "center" ? target.id : null,
  }).select("trip_number").single();
  if (error?.code === "23505") return { ok: false, error: "alreadyActive" };
  if (error) throw new TrackingStoreError("startLinkedTrip", error.code);
  const tripNumber = (data as { trip_number: number | string | null } | null)?.trip_number;
  return { ok: true, tripNumber: tripNumber === null || tripNumber === undefined ? null : Number(tripNumber) };
}

/** Ends every open trip serving a maintenance card (the card left its transit stage). */
export async function endCardTrips(cardId: string): Promise<number> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("trips").update({ ended_at: new Date().toISOString() }).eq("maintenance_card_id", cardId).is("ended_at", null).select("driver_id");
  if (error) throw new TrackingStoreError("endCardTrips", error.code);
  const drivers = [...new Set(((data ?? []) as { driver_id: string }[]).map((row) => row.driver_id))];
  if (drivers.length > 0) {
    const { error: stateError } = await client.from("tracking_state").update({ deviated: false }).in("user_id", drivers);
    if (stateError) reportTrackingError("endCardTripsState", new TrackingStoreError("endCardTripsState", stateError.code));
  }
  return drivers.length;
}

export async function endTrip(userId: string, endOdometerKm: number | null = null): Promise<void> {
  const client = createSupabaseAdminClient();
  const patch = endOdometerKm === null ? { ended_at: new Date().toISOString() } : { ended_at: new Date().toISOString(), end_odometer_km: endOdometerKm };
  const { error } = await client.from("trips").update(patch).eq("driver_id", userId).is("ended_at", null);
  if (error) throw new TrackingStoreError("endTrip", error.code);
  // The next report recomputes deviation; clear the flag now so the map is not stale.
  const { error: stateError } = await client.from("tracking_state").update({ deviated: false }).eq("user_id", userId);
  if (stateError) reportTrackingError("endTripState", new TrackingStoreError("endTripState", stateError.code));
}

export type CloseTripError = "invalid" | "tooEarly" | "ended" | "failed";

/**
 * Follow-up closes somebody's trip open for more than `staleTripHours` (user decision
 * 2026-12-20). The conditional update makes a close racing the traveler's own end, or the
 * automatic close at 5 hours, safe: only one wins. Caller authorizes `trips:close`.
 */
export async function closeTrip(actorId: string, tripId: string, scope: TravelerScope, now: number = Date.now()): Promise<{ ok: true } | { ok: false; error: CloseTripError }> {
  // A trip of a traveler the reader does not monitor is reported as unknown (2026-12-22).
  if (scope.length === 0) return { ok: false, error: "invalid" };
  const client = createSupabaseAdminClient();
  const before = new Date(now - TRACKING_CONFIG.staleTripHours * 60 * 60_000).toISOString();
  const { data, error } = await client.from("trips").update({ ended_at: new Date(now).toISOString(), close_reason: "monitoring", closed_by: actorId })
    .eq("id", tripId).in("traveler_role", [...scope]).is("ended_at", null).lte("started_at", before).select("driver_id");
  if (error) throw new TrackingStoreError("closeTrip", error.code);
  const closed = (data ?? [])[0] as { driver_id: string } | undefined;
  if (!closed) {
    const current = await client.from("trips").select("ended_at").eq("id", tripId).in("traveler_role", [...scope]).maybeSingle();
    if (current.error) throw new TrackingStoreError("closeTripCheck", current.error.code);
    return { ok: false, error: !current.data ? "invalid" : (current.data as { ended_at: string | null }).ended_at ? "ended" : "tooEarly" };
  }
  const { error: stateError } = await client.from("tracking_state").update({ deviated: false }).eq("user_id", closed.driver_id);
  if (stateError) reportTrackingError("closeTripState", new TrackingStoreError("closeTripState", stateError.code));
  return { ok: true };
}

export type StaleTrip = Readonly<{
  id: string;
  number: number | null;
  userId: string;
  person: string;
  origin: string | null;
  destination: string | null;
  startedAt: string;
  /** Last GPS report received from this person; null when none is stored. */
  lastSeenAt: string | null;
}>;

/**
 * Trips still open `staleTripHours` after they started, oldest first, with
 * the total. Read only (see `closeTrip`). Caller authorizes `tracking:manage`.
 */
export async function loadStaleTrips(scope: TravelerScope, now: number = Date.now(), limit = 50): Promise<{ trips: StaleTrip[]; total: number }> {
  if (scope.length === 0) return { trips: [], total: 0 };
  const client = createSupabaseAdminClient();
  const before = new Date(now - TRACKING_CONFIG.staleTripHours * 60 * 60_000).toISOString();
  const { data, error, count } = await client.from("trips").select("id,trip_number,driver_id,origin,destination,started_at", { count: "exact" })
    .in("traveler_role", [...scope]).is("ended_at", null).not("started_at", "is", null).lt("started_at", before)
    .order("started_at", { ascending: true }).limit(limit);
  if (error) throw new TrackingStoreError("staleTrips", error.code);
  const rows = (data ?? []) as { id: string; trip_number: number | string | null; driver_id: string; origin: string | null; destination: string | null; started_at: string }[];
  if (rows.length === 0) return { trips: [], total: count ?? 0 };
  const userIds = [...new Set(rows.map((row) => row.driver_id))];
  const [names, states] = await Promise.all([
    displayNames(client, userIds),
    client.from("tracking_state").select("user_id,last_seen_at").in("user_id", userIds),
  ]);
  if (states.error) throw new TrackingStoreError("staleTripStates", states.error.code);
  const seen = new Map(((states.data ?? []) as { user_id: string; last_seen_at: string | null }[]).map((row) => [row.user_id, row.last_seen_at]));
  return {
    total: count ?? rows.length,
    trips: rows.map((row) => ({
      id: row.id,
      number: row.trip_number === null ? null : Number(row.trip_number),
      userId: row.driver_id,
      person: names.get(row.driver_id)?.name ?? "—",
      origin: row.origin,
      destination: row.destination,
      startedAt: row.started_at,
      lastSeenAt: seen.get(row.driver_id) ?? null,
    })),
  };
}

export type SupervisorFieldData = Readonly<{
  destinations: { type: Zone["type"]; id: string; name: string }[];
  trip: { id: string; destination: string | null; startedAt: string | null } | null;
}>;

export async function loadSupervisorField(userId: string): Promise<SupervisorFieldData> {
  const client = createSupabaseAdminClient();
  const [zones, trip] = await Promise.all([fetchZoneRecords(client), fetchActiveTrip(client, userId)]);
  return {
    destinations: activeZones(zones).map(({ type, id, name }) => ({ type, id, name })),
    trip: trip ? { id: trip.id, destination: trip.destination, startedAt: trip.startedAt } : null,
  };
}

/** Whether this account has an open trip (drives the live field camera on every supervisor page). */
export async function hasActiveTrip(userId: string): Promise<boolean> {
  return (await fetchActiveTrip(createSupabaseAdminClient(), userId)) !== null;
}

// ── Admin: live view and geofences ──────────────────────────────────────────

export type LivePerson = Readonly<{
  userId: string;
  name: string;
  status: LiveStatus;
  signalLost: boolean;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  lastSeenAt: string | null;
  stopDurationS: number | null;
  deviated: boolean;
  insideZones: string[];
  tripDestination: string | null;
  /** Branch from the account profile (free text), for filtering. */
  branch: string | null;
  /** The traveler's system role (Supervisor, Worker, Driver, …), shown instead of assuming "supervisor" (2026-12-10). */
  role: SystemRoleKey | null;
  /** Speed of the latest point in the last 10 minutes, km/h. */
  speedKmh: number | null;
  /** Road speed limit at the last position (km/h); null until a map provider is connected (see speed-limits.ts). */
  speedLimitKmh: number | null;
  /** Active trip's start and destination points, when both are known. */
  tripRoute: { start: LatLng; end: LatLng; startedAt: string | null } | null;
}>;

export type LiveEvent = Readonly<{
  id: number;
  userId: string;
  name: string;
  kind: EventKind;
  occurredAt: string;
  zoneName: string | null;
  durationS: number | null;
  distanceM: number | null;
}>;

export type LiveTracking = Readonly<{ people: LivePerson[]; events: LiveEvent[]; zones: ZoneRecord[]; generatedAt: string }>;

type EventRow = { id: number; user_id: string; kind: EventKind; occurred_at: string; zone_name: string | null; duration_s: number | null; distance_m: number | null };

type Person = { name: string; branch: string | null; role: SystemRoleKey | null };

type AuthUserMeta = { user_metadata?: Record<string, unknown>; app_metadata?: Record<string, unknown> };

function personOf(user: AuthUserMeta): Person {
  // The first-login profile is stored in user_metadata.profile (see features/auth/profile-actions.ts).
  const profile = user.user_metadata?.profile as { branch?: unknown } | undefined;
  const branch = typeof profile?.branch === "string" ? profile.branch.trim() : "";
  // Display only: the role label for trip pages. Authorization never reads it from here.
  return { name: accountLabel(user), branch: branch || null, role: resolveRoleFromAppMetadata(user.app_metadata) };
}

/**
 * Display names (and profile branch) of these accounts, for showing only:
 * never use them to decide access. Cached per server instance for
 * NAME_CACHE_MS, so the feeds polled every 30 s do not re-read the same
 * accounts on every request; a rename shows up within that time.
 */
const NAME_CACHE_MS = 60_000;
const NAME_CACHE_MAX = 2_000;
const nameCache = new Map<string, { person: Person; at: number }>();

export async function displayNames(client: SupabaseClient, ids: readonly string[]): Promise<Map<string, Person>> {
  const names = new Map<string, Person>();
  if (ids.length === 0) return names;
  const now = Date.now();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const hit = nameCache.get(id);
    if (hit && now - hit.at < NAME_CACHE_MS) names.set(id, hit.person);
    else missing.push(id);
  }
  if (missing.length === 0) return names;
  const users = await loadAccounts(client, { ids: missing }).catch((error: { code?: string }) => { throw new TrackingStoreError("users", error.code); });
  if (nameCache.size + users.length > NAME_CACHE_MAX) nameCache.clear();
  for (const user of users) {
    const person = personOf(user);
    names.set(user.id, person);
    nameCache.set(user.id, { person, at: now });
  }
  return names;
}

/** Recent detection events read before keeping those of monitored people (then the newest 100). */
const LIVE_EVENT_READ = 400;
const LIVE_EVENT_LIMIT = 100;

export async function loadLiveTracking(scope: TravelerScope, now: number = Date.now()): Promise<LiveTracking> {
  const client = createSupabaseAdminClient();
  if (scope.length === 0) return { people: [], events: [], zones: await fetchZoneRecords(client), generatedAt: new Date(now).toISOString() };
  const since = new Date(now - 24 * 60 * 60_000).toISOString();
  const today = todayWindow(now);
  // Only accounts with at least one trip today are listed (user decision, 2026-12-06); filtered in the query.
  const trips = await client
    .from("trips")
    .select("driver_id,destination,started_at,ended_at,origin_latitude,origin_longitude,destination_latitude,destination_longitude")
    .in("traveler_role", [...scope])
    .lt("started_at", today.end)
    .or(`ended_at.is.null,ended_at.gte.${today.start}`)
    .order("started_at", { ascending: false })
    .limit(1000);
  if (trips.error) throw new TrackingStoreError("liveTrips", trips.error.code);
  type LiveTripRow = { driver_id: string; destination: string | null; started_at: string | null; ended_at: string | null } & Pick<TripRow, "origin_latitude" | "origin_longitude" | "destination_latitude" | "destination_longitude">;
  const tripRows = (trips.data ?? []) as LiveTripRow[];
  const visibleIds = [...new Set(tripRows.map((row) => row.driver_id))];

  const [states, events, zones, speeds] = await Promise.all([
    visibleIds.length === 0
      ? Promise.resolve({ data: [] as StateRow[], error: null })
      : inChunks<StateRow>(visibleIds, (chunk) => client.from("tracking_state").select(STATE_COLUMNS).in("user_id", chunk).overrideTypes<StateRow[], { merge: false }>()),
    client.from("tracking_events").select("id,user_id,kind,occurred_at,zone_name,duration_s,distance_m").gte("occurred_at", since).order("occurred_at", { ascending: false }).limit(LIVE_EVENT_READ),
    fetchZoneRecords(client),
    // One row per person: their newest report in the last 10 minutes.
    client.rpc("latest_location_speeds", { p_since: new Date(now - 10 * 60_000).toISOString() }),
  ]);
  if (states.error) throw new TrackingStoreError("liveStates", states.error.code);
  if (events.error) throw new TrackingStoreError("liveEvents", events.error.code);
  if (speeds.error) reportTrackingError("liveSpeeds", new TrackingStoreError("liveSpeeds", speeds.error.code));

  const stateRows = (states.data ?? []) as StateRow[];
  const allEventRows = (events.data ?? []) as EventRow[];
  const names = await displayNames(client, [...new Set([...visibleIds, ...allEventRows.map((row) => row.user_id)])]);
  // Events of people outside the reader's travelers are never shown (2026-12-22).
  const listed = new Set(visibleIds);
  const eventRows = allEventRows.filter((row) => listed.has(row.user_id) || monitorsTraveler(scope, names.get(row.user_id)?.role)).slice(0, LIVE_EVENT_LIMIT);
  const stateByUser = new Map(stateRows.map((row) => [row.user_id, row]));
  // Destination and route come from the account's open trip only; ended trips today keep the account listed.
  const tripByUser = new Map(tripRows.filter((row) => row.ended_at === null).map((row) => {
    const [a, b, c, d] = [num(row.origin_latitude), num(row.origin_longitude), num(row.destination_latitude), num(row.destination_longitude)];
    const route = a !== null && b !== null && c !== null && d !== null ? { start: { lat: a, lng: b }, end: { lat: c, lng: d }, startedAt: row.started_at } : null;
    return [row.driver_id, { destination: row.destination, route }];
  }));
  const speedByUser = new Map<string, number | null>();
  for (const row of (speeds.error ? [] : speeds.data ?? []) as { user_id: string; speed_mps: number | string | null }[]) {
    if (!speedByUser.has(row.user_id)) speedByUser.set(row.user_id, num(row.speed_mps));
  }
  const zoneNames = new Map(zones.map((zone) => [`${zone.type}:${zone.id}`, zone.name]));

  const people = visibleIds.map((userId): LivePerson => {
    const stateRow = stateByUser.get(userId);
    // An account with a trip today but no location report yet shows as not tracking.
    const state = stateRow ? toEngineState(stateRow) : initialState(now);
    const live = liveStatus(state, now);
    const row = { user_id: userId };
    return {
      userId: row.user_id,
      name: names.get(row.user_id)?.name ?? "—",
      status: live.status,
      signalLost: live.signalLost,
      lat: state.last?.lat ?? null,
      lng: state.last?.lng ?? null,
      accuracyM: state.last?.accuracyM ?? null,
      lastSeenAt: iso(state.lastSeenAt),
      stopDurationS: live.stopDurationS,
      deviated: state.deviated && tripByUser.has(row.user_id),
      insideZones: state.insideZones.flatMap((key) => zoneNames.get(key) ?? []),
      tripDestination: tripByUser.get(row.user_id)?.destination ?? null,
      branch: names.get(row.user_id)?.branch ?? null,
      role: names.get(row.user_id)?.role ?? null,
      speedKmh: (() => { const mps = speedByUser.get(row.user_id); return mps === null || mps === undefined ? null : Math.round(mps * 3.6); })(),
      speedLimitKmh: state.last ? speedLimits.limitKmh({ lat: state.last.lat, lng: state.last.lng }) : null,
      tripRoute: tripByUser.get(row.user_id)?.route ?? null,
    };
  });

  return {
    people,
    events: eventRows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: names.get(row.user_id)?.name ?? "—",
      kind: row.kind,
      occurredAt: row.occurred_at,
      zoneName: row.zone_name,
      durationS: row.duration_s,
      distanceM: row.distance_m,
    })),
    zones,
    generatedAt: new Date(now).toISOString(),
  };
}

export async function saveZone(input: ZoneInput): Promise<"saved" | "notFound"> {
  const client = createSupabaseAdminClient();
  const table = input.type === "branch" ? "branches" : "maintenance_centers";
  const { data, error } = await client
    .from(table)
    .update({
      latitude: input.geofence?.lat ?? null,
      longitude: input.geofence?.lng ?? null,
      geofence_radius_m: input.geofence?.radiusM ?? null,
    })
    .eq("id", input.id)
    .select("id");
  if (error) throw new TrackingStoreError("saveZone", error.code);
  return (data ?? []).length === 1 ? "saved" : "notFound";
}

// ── Admin: one person's trip detail ─────────────────────────────────────────

export type TripNote = Readonly<{ id: string; body: string; createdAt: string; authorName: string; tripId: string | null }>;

export type TripDetail = Readonly<{
  person: LivePerson;
  phone: string | null;
  vehicle: string | null;
  vehicleDescription: string | null;
  tripStartedAt: string | null;
  /** The open trip; null without one. */
  tripId: string | null;
  /** Reason of the active trip (Driver trips since 2026-12-12) and the written reason for "other"; null when none. */
  tripPurpose: TripPurpose | null;
  tripPurposeNote: string | null;
  /** The recorded reason (signed, short-lived); null when none. `Gone`: its file was deleted after 90 days. */
  tripPurposeVoiceUrl: string | null;
  tripPurposeVoiceGone: boolean;
  /** Points of the active trip (or the last 2 hours without a trip), oldest first. */
  path: LatLng[];
  /** How many stored points the path filter hid, and why (GPS diagnostics). Stored rows are never changed. */
  pathStats: TrackStats;
  notes: TripNote[];
  generatedAt: string;
}>;

const NOTE_MAX_LENGTH = 1000;

export function parseNoteBody(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body.length >= 1 && body.length <= NOTE_MAX_LENGTH ? body : null;
}

type PathRow = { latitude: number | string; longitude: number | string; accuracy_m: number | string | null; recorded_at: string };

/**
 * The drawn path: stored points without inaccurate fixes and GPS jumps (older
 * clients sent every fix). Read-only: filters a copy in memory and never
 * updates or deletes `location_reports` rows.
 */
function tripPath(rows: readonly PathRow[]): { path: LatLng[]; stats: TrackStats } {
  const samples = rows.flatMap((row) => {
    const lat = Number(row.latitude);
    const lng = Number(row.longitude);
    const recordedAt = Date.parse(row.recorded_at);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(recordedAt)) return [];
    return [{ lat, lng, accuracyM: num(row.accuracy_m), recordedAt }];
  });
  const { path, stats } = cleanTrackWithStats(samples, TRACKING_CONFIG.maxPathAccuracyM, TRACKING_CONFIG.maxPlausibleSpeedMps);
  return { path: path.map(({ lat, lng }) => ({ lat, lng })), stats };
}

/** Live detail for one tracked account, or null when it has no tracking record. Caller authorizes `tracking:manage`. */
export async function loadTripDetail(userId: string, scope: TravelerScope, now: number = Date.now()): Promise<TripDetail | null> {
  // Only people with a trip today among the reader's travelers (the live list) have a detail page.
  const overview = await loadLiveTracking(scope, now);
  const person = overview.people.find((candidate) => candidate.userId === userId);
  if (!person) return null;
  const client = createSupabaseAdminClient();
  const trip = await fetchActiveTrip(client, userId);
  const since = trip?.startedAt ?? new Date(now - 2 * 60 * 60_000).toISOString();

  const [userResult, points, notes, tripRow] = await Promise.all([
    client.auth.admin.getUserById(userId),
    // Paged: one response holds at most 1000 rows; a full day at one point per 30 s is up to 2,880.
    readAll((from, to) => client.from("location_reports").select("latitude,longitude,accuracy_m,recorded_at").eq("user_id", userId).gte("recorded_at", since).order("recorded_at", { ascending: true }).range(from, to), { max: 3000 }),
    client.from("trip_notes").select("id,body,created_at,author_id,trip_id").eq("subject_id", userId).order("created_at", { ascending: false }).limit(50),
    trip ? withPurposeVoice((voice) => client.from("trips").select(`purpose,purpose_note${voice},vehicle:vehicles(plate_number,description)`).eq("id", trip.id).maybeSingle()) : Promise.resolve({ data: null, error: null }),
  ]);
  if (points.error) throw new TrackingStoreError("detailPath", points.error.code);
  if (notes.error) reportTrackingError("detailNotes", new TrackingStoreError("detailNotes", notes.error.code));

  const user = userResult.data?.user ?? null;
  const phone = user ? accountPhone(user) : null;

  // Vehicle of the active trip, otherwise a vehicle assigned to this supervisor.
  type VehicleRow = { plate_number: string; description: string | null };
  const tripData = tripRow.data as unknown as { purpose: TripPurpose | null; purpose_note: string | null; purpose_voice_path?: string | null; vehicle: VehicleRow | null } | null;
  let vehicleRow = tripData?.vehicle ?? null;
  if (!vehicleRow) {
    const assigned = await client.from("vehicles").select("plate_number,description").eq("supervisor_id", userId).order("plate_number").limit(1).maybeSingle();
    if (assigned.error) reportTrackingError("detailVehicle", new TrackingStoreError("detailVehicle", assigned.error.code));
    vehicleRow = (assigned.data as VehicleRow | null) ?? null;
  }

  const track = tripPath((points.data ?? []) as PathRow[]);
  const noteRows = (notes.error ? [] : notes.data ?? []) as { id: string; body: string; created_at: string; author_id: string; trip_id: string | null }[];
  const [authors, voices] = await Promise.all([
    displayNames(client, [...new Set(noteRows.map((row) => row.author_id))]),
    signFiles(client, TRIP_VOICE_BUCKET, [tripData?.purpose_voice_path], TRIP_VOICE_SECONDS),
  ]);

  return {
    person,
    phone,
    vehicle: vehicleRow?.plate_number ?? null,
    vehicleDescription: vehicleRow?.description ?? null,
    tripStartedAt: trip?.startedAt ?? null,
    tripId: trip?.id ?? null,
    tripPurpose: tripData?.purpose ?? null,
    tripPurposeNote: tripData?.purpose_note ?? null,
    tripPurposeVoiceUrl: voices.urls.get(tripData?.purpose_voice_path ?? "") ?? null,
    tripPurposeVoiceGone: voices.gone.has(tripData?.purpose_voice_path ?? ""),
    path: track.path,
    pathStats: track.stats,
    notes: noteRows.map((row) => ({ id: row.id, body: row.body, createdAt: row.created_at, authorName: authors.get(row.author_id)?.name ?? "—", tripId: row.trip_id })),
    generatedAt: new Date(now).toISOString(),
  };
}

/** Appends a note about a tracked account, linked to its active trip if any. Caller authorizes `tracking:manage`. */
export async function addTripNote(subjectId: string, authorId: string, body: string, scope: TravelerScope): Promise<"saved" | "notFound"> {
  const client = createSupabaseAdminClient();
  if (!(await personInScope(client, subjectId, scope))) return "notFound";
  const { data: state, error: stateError } = await client.from("tracking_state").select("user_id").eq("user_id", subjectId).maybeSingle();
  if (stateError) throw new TrackingStoreError("noteSubject", stateError.code);
  if (!state) return "notFound";
  const trip = await fetchActiveTrip(client, subjectId);
  const { error } = await client.from("trip_notes").insert({ subject_id: subjectId, author_id: authorId, trip_id: trip?.id ?? null, body });
  if (error) throw new TrackingStoreError("addNote", error.code);
  return "saved";
}

// ── Admin: movement history ─────────────────────────────────────────────────

/** Trips listed per month; more is not a realistic month for one person. */
const HISTORY_TRIP_LIMIT = 300;
/** This page does not refresh itself, so its recordings stay playable for an hour. */
const HISTORY_VOICE_SECONDS = 3600;
/** Rows per request: at or below Supabase's default API max-rows (1000). */
const POINT_PAGE_SIZE = 1000;
/** Upper bound of stored points read for one trip (~7 days at one point every 30 s). */
const MAX_TRIP_POINTS = 20_000;
/** Trips whose stored points are read at the same time. */
const POINT_READ_CONCURRENCY = 4;

type HistoryTripRow = { id: string; trip_number: number | string | null; origin: string | null; destination: string | null; started_at: string; ended_at: string | null; purpose: string | null; purpose_note: string | null; purpose_voice_path?: string | null };

type TripTrack = { path: LatLng[]; pointCount: number; truncated: boolean; retention: "kept" | "partial" | "expired" };

let retentionCache: { days: number; at: number } | null = null;

/**
 * Days raw GPS points are kept (`retention_settings.gps_history`, the value the
 * purge job uses). Cached for 10 minutes; falls back to the config value when
 * the row cannot be read, so a read failure never hides a stored route.
 */
async function gpsRetentionDays(client: SupabaseClient, now: number): Promise<number> {
  if (retentionCache && now - retentionCache.at < 10 * 60_000) return retentionCache.days;
  const { data, error } = await client.from("retention_settings").select("days").eq("key", "gps_history").maybeSingle();
  if (error || !data) {
    if (error) reportTrackingError("retentionSettings", new TrackingStoreError("retentionSettings", error.code));
    return TRACKING_CONFIG.retentionDays;
  }
  retentionCache = { days: Number((data as { days: number }).days), at: now };
  return retentionCache.days;
}

/**
 * The recorded route of one trip: this person's stored points between the
 * trip's start and end (now, while open), through the same read-only path
 * filter as the live trip detail. Pages through the rows so the API row cap
 * never cuts a route short silently.
 */
async function readTripTrack(client: SupabaseClient, userId: string, row: Pick<HistoryTripRow, "started_at" | "ended_at">, now: number, retentionDays: number): Promise<TripTrack> {
  const retention = routeRetention(row.started_at, row.ended_at, retentionDays, now);
  // Every point of this trip is past the retention period: nothing to read.
  if (retention === "expired") return { path: [], pointCount: 0, truncated: false, retention };
  const to = row.ended_at ?? new Date(now).toISOString();
  const rows: PathRow[] = [];
  let truncated = false;
  for (;;) {
    const { data, error } = await client
      .from("location_reports")
      .select("latitude,longitude,accuracy_m,recorded_at")
      .eq("user_id", userId)
      .gte("recorded_at", row.started_at)
      .lte("recorded_at", to)
      .order("recorded_at", { ascending: true })
      .range(rows.length, rows.length + POINT_PAGE_SIZE - 1);
    if (error) throw new TrackingStoreError("historyPoints", error.code);
    const page = (data ?? []) as PathRow[];
    rows.push(...page);
    if (page.length < POINT_PAGE_SIZE) break;
    if (rows.length >= MAX_TRIP_POINTS) { truncated = true; break; }
  }
  return { path: tripPath(rows).path, pointCount: rows.length, truncated, retention };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const tripNumber = (value: number | string | null) => (value === null ? null : Number(value));

/** `retention`: "expired" when the trip's GPS points were deleted by the retention job, "partial" when its start was. */
export type HistoryRoute = Readonly<{ tripId: string; path: LatLng[]; pointCount: number; truncated: boolean; retention: "kept" | "partial" | "expired" }>;

export type MovementHistory = Readonly<{
  person: { name: string; branch: string | null };
  month: HistoryMonth;
  trips: HistoryTrip[];
  /** True when the month has more trips than are listed. */
  limited: boolean;
  /** Route of the trip opened first (the requested one, else the newest), if any. */
  initialRoute: HistoryRoute | null;
  /** Days raw GPS points are kept (trips themselves are permanent). */
  retentionDays: number;
  generatedAt: string;
}>;

/**
 * One person's trips that started in a month (Asia/Riyadh; `requestedMonth` is
 * YYYY-MM, else the current month), each with its recorded distance. Null when
 * the account does not exist. Caller authorizes `tracking:manage`; every query
 * is scoped to `userId`.
 */
export async function loadMovementHistory(userId: string, requestedMonth: unknown, selectedTripId: string | null, scope: TravelerScope, now: number = Date.now()): Promise<MovementHistory | null> {
  const month = resolveHistoryMonth(requestedMonth, now);
  const client = createSupabaseAdminClient();
  if (scope.length === 0) return null;
  const [userResult, trips] = await Promise.all([
    client.auth.admin.getUserById(userId),
    withPurposeVoice((voice) => client
      .from("trips")
      .select(`id,trip_number,origin,destination,started_at,ended_at,purpose,purpose_note${voice}`)
      .eq("driver_id", userId)
      .in("traveler_role", [...scope])
      .gte("started_at", new Date(month.start).toISOString())
      .lt("started_at", new Date(month.end).toISOString())
      .order("started_at", { ascending: false })
      .limit(HISTORY_TRIP_LIMIT + 1)),
  ]);
  if (userResult.error?.status === 404 || (!userResult.error && !userResult.data?.user)) return null;
  if (userResult.error) throw new TrackingStoreError("historyUser", userResult.error.code);
  if (trips.error) throw new TrackingStoreError("historyTrips", trips.error.code);
  // A person outside the reader's travelers is reported as unknown (2026-12-22).
  if (!monitorsTraveler(scope, resolveRoleFromAppMetadata(userResult.data.user.app_metadata))) return null;

  const allRows = (trips.data ?? []) as unknown as HistoryTripRow[];
  const rows = allRows.slice(0, HISTORY_TRIP_LIMIT);
  const retentionDays = await gpsRetentionDays(client, now);
  const [tracks, voices] = await Promise.all([
    mapLimit(rows, POINT_READ_CONCURRENCY, (row) => readTripTrack(client, userId, row, now, retentionDays)),
    signFiles(client, TRIP_VOICE_BUCKET, rows.map((row) => row.purpose_voice_path), HISTORY_VOICE_SECONDS),
  ]);
  const selectedIndex = Math.max(0, rows.findIndex((row) => row.id === selectedTripId));
  const selected = rows[selectedIndex];

  return {
    person: personOf(userResult.data.user),
    month,
    trips: rows.map((row, index) => ({
      id: row.id,
      number: tripNumber(row.trip_number),
      origin: row.origin,
      destination: row.destination,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      distanceM: pathDistanceM(tracks[index].path),
      pointCount: tracks[index].pointCount,
      routeExpired: tracks[index].retention === "expired",
      purpose: row.purpose,
      purposeNote: row.purpose_note,
      purposeVoiceUrl: voices.urls.get(row.purpose_voice_path ?? "") ?? null,
      purposeVoiceGone: voices.gone.has(row.purpose_voice_path ?? ""),
    })),
    limited: allRows.length > HISTORY_TRIP_LIMIT,
    initialRoute: selected ? { tripId: selected.id, ...tracks[selectedIndex] } : null,
    retentionDays,
    generatedAt: new Date(now).toISOString(),
  };
}

/** Recorded route of one trip of `userId`; null when that trip is not theirs. Caller authorizes `tracking:manage`. */
export async function loadHistoryRoute(userId: string, tripId: string, scope: TravelerScope, now: number = Date.now()): Promise<HistoryRoute | null> {
  if (scope.length === 0) return null;
  const client = createSupabaseAdminClient();
  if (!(await personInScope(client, userId, scope))) return null;
  const { data, error } = await client.from("trips").select("id,started_at,ended_at").eq("id", tripId).eq("driver_id", userId).in("traveler_role", [...scope]).not("started_at", "is", null).maybeSingle();
  if (error) throw new TrackingStoreError("historyTrip", error.code);
  if (!data) return null;
  const row = data as Pick<HistoryTripRow, "id" | "started_at" | "ended_at">;
  return { tripId: row.id, ...(await readTripTrack(client, userId, row, now, await gpsRetentionDays(client, now))) };
}
