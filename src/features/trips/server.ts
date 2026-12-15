import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadScope, serverBranchOf, type Actor } from "@/features/maintenance/server";
import { activeZones, displayNames, endTrip, fetchZoneRecords, startTrip, TrackingStoreError, type TripDestination, type TripError, type TripLinks } from "@/features/tracking/server";
import { distanceM, isInServiceRegion, type LatLng } from "@/features/tracking/geo";
import { findOrRegisterVehicle } from "@/features/vehicles/register";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { advanceAssignment } from "@/features/assignments/server";
import { estimateArrival, tripStatus, type MyTrip, type TripAssignment, type TripPurpose, type TripScopeKind } from "./model";

/**
 * My Trips: the signed-in account's own trips (it traveled) and the trips of
 * vehicles it supervises (directly or through a branch it supervises).
 * Callers authorize `trips:own` first.
 *
 * Scope "own" (Worker, user decision 2026-12-09: a Worker may drive a vehicle
 * to pick up a client or go somewhere): only the account's own trips, any
 * vehicle may be linked, and no maintenance card.
 *
 * Scope "driver" (user decisions 2026-12-10): only the account's own trips;
 * a vehicle is required (one of the Driver's own branch, or the vehicle of a
 * task assigned to them, which may also link its maintenance card) and so is
 * the odometer at departure and arrival.
 */
export type TripScope = TripScopeKind;

type Client = SupabaseClient;

export class TripsStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`trips ${operation} failed (${code ?? "unknown"})`);
    this.name = "TripsStoreError";
    this.code = code;
  }
}

export function reportTripsError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `trips:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

const num = (value: number | string | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

/** Vehicles the actor supervises directly or through a branch; null = every vehicle (Developer). */
async function supervisedVehicleIds(client: Client, actor: Actor): Promise<string[] | null> {
  const scope = await loadScope(client, actor);
  if (scope === "all") return null;
  if (scope.branchIds.length === 0) return scope.vehicleIds;
  const { data, error } = await client.from("vehicles").select("id").in("branch_id", scope.branchIds).limit(5000);
  if (error) throw new TripsStoreError("branchVehicles", error.code);
  return [...new Set([...scope.vehicleIds, ...((data ?? []) as { id: string }[]).map((row) => row.id)])];
}

type TripRow = {
  id: string;
  trip_number: number | string;
  driver_id: string;
  vehicle_id: string | null;
  maintenance_card_id: string | null;
  origin: string | null;
  destination: string | null;
  branch_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  expected_arrival_at: string | null;
  start_odometer_km: number | string | null;
  end_odometer_km: number | string | null;
  assigned_task_id: string | null;
  purpose: TripPurpose | null;
  purpose_note: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  vehicle: { plate_number: string; description: string | null; status: string; branch_id: string } | null;
  card: { card_number: number | string } | null;
};

const TRIP_COLUMNS = "id,trip_number,driver_id,vehicle_id,maintenance_card_id,origin,destination,branch_id,started_at,ended_at,expected_arrival_at,start_odometer_km,end_odometer_km,assigned_task_id,purpose,purpose_note,destination_latitude,destination_longitude,vehicle:vehicles(plate_number,description,status,branch_id),card:maintenance_cards(card_number)";

export type { TripAssignment };

export type StartOptions = Readonly<{
  destinations: { type: "branch" | "center"; id: string; name: string; lat: number; lng: number }[];
  vehicles: { id: string; plate: string; description: string | null }[];
  cards: { id: string; number: number; vehicleId: string; centerId: string | null }[];
  /** Driver scope only (empty otherwise). */
  assignments: TripAssignment[];
  /** Driver scope only: latest recorded odometer per offered vehicle (hint; the server re-checks). */
  lastOdometerKm: Record<string, number>;
}>;

export type MyTripsData = Readonly<{
  trips: MyTrip[];
  branches: { id: string; name: string }[];
  activeTripId: string | null;
  start: StartOptions;
  /** Driver scope: whether the account has a server-held branch (its vehicle list comes from it). */
  branchSet: boolean;
  generatedAt: string;
}>;

const NO_ID = "00000000-0000-0000-0000-000000000000";

type AssignmentRow = {
  id: string; description: string; status: string; vehicle_id: string | null; maintenance_card_id: string | null;
  vehicle: { plate_number: string; description: string | null } | null;
  card: { card_number: number | string } | null;
};

/** Open tasks assigned to the person (responsible or backup) that carry a vehicle, oldest first. */
async function openVehicleAssignments(client: Client, userId: string): Promise<TripAssignment[]> {
  const { data, error } = await client.from("assigned_tasks")
    .select("id,description,status,vehicle_id,maintenance_card_id,vehicle:vehicles(plate_number,description),card:maintenance_cards(card_number)")
    .or(`assignee_id.eq.${userId},backup_id.eq.${userId}`)
    .neq("status", "completed")
    .not("vehicle_id", "is", null)
    .order("created_at", { ascending: true })
    .limit(50);
  if (error) throw new TripsStoreError("assignments", error.code);
  return ((data ?? []) as unknown as AssignmentRow[]).filter((row) => row.vehicle_id !== null).map((row) => ({
    taskId: row.id,
    description: row.description,
    vehicleId: row.vehicle_id as string,
    plate: row.vehicle?.plate_number ?? null,
    vehicleDescription: row.vehicle?.description ?? null,
    cardNumber: row.card ? Number(row.card.card_number) : null,
  }));
}

/**
 * `branchId` is the caller's server-held branch; it is used only by the
 * "driver" scope, whose own-choice vehicles are the vehicles of that branch.
 */
export async function loadMyTrips(actor: Actor, now: number = Date.now(), scope: TripScope = "supervised", branchId: string | null = null): Promise<MyTripsData> {
  const client = createSupabaseAdminClient();
  // "own" and "driver": no supervised vehicles, so only the account's own trips are listed.
  const vehicleIds = scope === "supervised" ? await supervisedVehicleIds(client, actor) : [];

  let query = client.from("trips").select(TRIP_COLUMNS).order("created_at", { ascending: false }).limit(500);
  if (vehicleIds !== null) {
    query = vehicleIds.length > 0 ? query.or(`driver_id.eq.${actor.id},vehicle_id.in.(${vehicleIds.join(",")})`) : query.eq("driver_id", actor.id);
  }
  let vehicleQuery = client.from("vehicles").select("id,plate_number,description,status").order("plate_number").limit(1000);
  if (vehicleIds !== null && scope === "supervised") vehicleQuery = vehicleIds.length > 0 ? vehicleQuery.in("id", vehicleIds) : vehicleQuery.eq("id", NO_ID);
  if (scope === "driver") vehicleQuery = vehicleQuery.eq("branch_id", branchId ?? NO_ID);
  // A Worker's trips may link only vehicles of their own server-held branch (branch isolation, 2026-12-15).
  if (scope === "own" && !actor.unrestricted) vehicleQuery = vehicleQuery.eq("branch_id", (await serverBranchOf(client, actor.id)) ?? NO_ID);
  const [trips, branches, zones, vehicles, assignments] = await Promise.all([
    query,
    client.from("branches").select("id,name").order("name").limit(1000),
    fetchZoneRecords(client),
    vehicleQuery,
    scope === "driver" ? openVehicleAssignments(client, actor.id) : Promise.resolve([]),
  ]);
  if (trips.error) throw new TripsStoreError("list", trips.error.code);
  if (branches.error) throw new TripsStoreError("branches", branches.error.code);
  if (vehicles.error) throw new TripsStoreError("vehicles", vehicles.error.code);
  const rows = (trips.data ?? []) as unknown as TripRow[];

  const openTravelers = [...new Set(rows.filter((row) => row.ended_at === null).map((row) => row.driver_id))];
  const [states, speeds, names] = await Promise.all([
    openTravelers.length
      ? client.from("tracking_state").select("user_id,last_latitude,last_longitude,stop_started_at").in("user_id", openTravelers)
      : Promise.resolve({ data: [], error: null }),
    openTravelers.length
      ? client.from("location_reports").select("user_id,speed_mps,recorded_at").in("user_id", openTravelers).gte("recorded_at", new Date(now - 10 * 60_000).toISOString()).order("recorded_at", { ascending: false }).limit(1000)
      : Promise.resolve({ data: [], error: null }),
    displayNames(client, [...new Set(rows.map((row) => row.driver_id))]),
  ]);
  if (states.error) throw new TripsStoreError("states", states.error.code);
  if (speeds.error) reportTripsError("speeds", new TripsStoreError("speeds", speeds.error.code));
  type StateRow = { user_id: string; last_latitude: number | string | null; last_longitude: number | string | null; stop_started_at: string | null };
  const stateByUser = new Map(((states.data ?? []) as StateRow[]).map((row) => [row.user_id, row]));
  const speedByUser = new Map<string, number | null>();
  for (const row of (speeds.error ? [] : speeds.data ?? []) as { user_id: string; speed_mps: number | string | null }[]) {
    if (!speedByUser.has(row.user_id)) speedByUser.set(row.user_id, num(row.speed_mps));
  }
  const branchNames = new Map(((branches.data ?? []) as { id: string; name: string }[]).map((row) => [row.id, row.name]));

  const list: MyTrip[] = rows.map((row) => {
    const open = row.ended_at === null;
    const state = open ? stateByUser.get(row.driver_id) : undefined;
    const position = state && state.last_latitude !== null && state.last_longitude !== null ? { lat: Number(state.last_latitude), lng: Number(state.last_longitude) } : null;
    const target = row.destination_latitude !== null && row.destination_longitude !== null ? { lat: Number(row.destination_latitude), lng: Number(row.destination_longitude) } : null;
    const remainingM = open && position && target ? Math.round(distanceM(position, target)) : open ? null : 0;
    const speedMps = open ? speedByUser.get(row.driver_id) ?? null : null;
    // A stop counts only once it has lasted the configured stop time.
    const stopped = open && state?.stop_started_at !== null && state?.stop_started_at !== undefined
      && now - Date.parse(state.stop_started_at) >= TRACKING_CONFIG.stopMinDurationMs;
    const branchId = row.vehicle?.branch_id ?? row.branch_id;
    return {
      id: row.id,
      number: Number(row.trip_number),
      travelerId: row.driver_id,
      traveler: names.get(row.driver_id)?.name ?? "—",
      isMine: row.driver_id === actor.id,
      vehicleId: row.vehicle_id,
      plate: row.vehicle?.plate_number ?? null,
      vehicleDescription: row.vehicle?.description ?? null,
      vehicleStatus: row.vehicle?.status ?? null,
      cardId: row.maintenance_card_id,
      cardNumber: row.card ? Number(row.card.card_number) : null,
      origin: row.origin,
      destination: row.destination,
      branchId,
      branchName: branchId ? branchNames.get(branchId) ?? null : null,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      expectedArrivalAt: row.expected_arrival_at,
      startOdometerKm: num(row.start_odometer_km),
      endOdometerKm: num(row.end_odometer_km),
      assignedTaskId: row.assigned_task_id,
      purpose: row.purpose,
      purposeNote: row.purpose_note,
      status: tripStatus({ endedAt: row.ended_at, expectedArrivalAt: row.expected_arrival_at }, stopped, now),
      remainingM,
      speedMps,
      estimatedArrivalAt: open ? estimateArrival(remainingM, speedMps, now) : null,
    };
  });

  // Open cards of supervised vehicles, to link a trip to the card it serves.
  let cardQuery = client.from("maintenance_cards").select("id,card_number,vehicle_id,maintenance_center_id").eq("status", "open").order("card_number", { ascending: false }).limit(1000);
  if (vehicleIds !== null) cardQuery = vehicleIds.length > 0 ? cardQuery.in("vehicle_id", vehicleIds) : cardQuery.eq("vehicle_id", NO_ID);
  const cards = scope !== "supervised" ? { data: [], error: null } : await cardQuery;
  if (cards.error) throw new TripsStoreError("cards", cards.error.code);

  const offeredVehicles = scope === "driver"
    ? [...new Set([...((vehicles.data ?? []) as { id: string }[]).map((row) => row.id), ...assignments.map((task) => task.vehicleId)])]
    : [];
  const lastOdometerKm = await lastOdometers(client, offeredVehicles);

  const usedBranches = new Set(list.map((trip) => trip.branchId).filter(Boolean));
  return {
    trips: list,
    branches: ((branches.data ?? []) as { id: string; name: string }[]).filter((branch) => usedBranches.has(branch.id)),
    activeTripId: list.find((trip) => trip.isMine && trip.endedAt === null)?.id ?? null,
    start: {
      destinations: activeZones(zones).map(({ type, id, name, lat, lng }) => ({ type, id, name, lat, lng })),
      vehicles: ((vehicles.data ?? []) as { id: string; plate_number: string; description: string | null }[]).map((row) => ({ id: row.id, plate: row.plate_number, description: row.description })),
      cards: ((cards.data ?? []) as { id: string; card_number: number | string; vehicle_id: string; maintenance_center_id: string | null }[])
        .map((row) => ({ id: row.id, number: Number(row.card_number), vehicleId: row.vehicle_id, centerId: row.maintenance_center_id })),
      assignments,
      lastOdometerKm,
    },
    branchSet: branchId !== null,
    generatedAt: new Date(now).toISOString(),
  };
}

export type StartTripError = TripError | "vehicle" | "card" | "odometer" | "odometerBelowLast" | "task" | "destination" | "plate" | "vehicleBranch" | "plateOtherBranch" | "purpose";

/**
 * The highest odometer reading recorded on any trip of the vehicle (departure
 * or arrival); null when none was recorded. Driver departures may not be lower
 * (2026-12-10, user request; also enforced by the `trips_odometer_floor`
 * trigger in migration 20261210170000).
 */
export async function lastVehicleOdometer(client: Client, vehicleId: string): Promise<number | null> {
  const highest = (column: "start_odometer_km" | "end_odometer_km") => client.from("trips").select(column)
    .eq("vehicle_id", vehicleId).not(column, "is", null).order(column, { ascending: false }).limit(1);
  const [start, end] = await Promise.all([highest("start_odometer_km"), highest("end_odometer_km")]);
  if (start.error) throw new TripsStoreError("odometerStart", start.error.code);
  if (end.error) throw new TripsStoreError("odometerEnd", end.error.code);
  const values = [
    ...((start.data ?? []) as { start_odometer_km: number | string }[]).map((row) => Number(row.start_odometer_km)),
    ...((end.data ?? []) as { end_odometer_km: number | string }[]).map((row) => Number(row.end_odometer_km)),
  ];
  return values.length ? Math.max(...values) : null;
}

/** Latest recorded reading per vehicle, for the start form's hint (the server re-checks exactly at start). */
async function lastOdometers(client: Client, vehicleIds: readonly string[]): Promise<Record<string, number>> {
  if (vehicleIds.length === 0) return {};
  const { data, error } = await client.from("trips").select("vehicle_id,start_odometer_km,end_odometer_km")
    .in("vehicle_id", [...vehicleIds]).or("start_odometer_km.not.is.null,end_odometer_km.not.is.null")
    .order("created_at", { ascending: false }).limit(5000);
  if (error) throw new TripsStoreError("odometers", error.code);
  const result: Record<string, number> = {};
  for (const row of (data ?? []) as { vehicle_id: string; start_odometer_km: number | string | null; end_odometer_km: number | string | null }[]) {
    for (const value of [row.start_odometer_km, row.end_odometer_km]) {
      if (value !== null) result[row.vehicle_id] = Math.max(result[row.vehicle_id] ?? 0, Number(value));
    }
  }
  return result;
}

export type StartLinks = Readonly<{
  vehicleId: string | null;
  cardId: string | null;
  expectedArrivalAt: string | null;
  /** Driver scope: required departure reading, and the assigned task the trip is started from (optional). */
  startOdometerKm?: number | null;
  assignedTaskId?: string | null;
  /** Driver scope: a typed, normalized plate; an unknown plate is registered in the Driver's branch. */
  plate?: string | null;
  /** Driver scope: the caller's server-held branch (own-choice vehicles must belong to it). */
  branchId?: string | null;
  /** Driver scope (2026-12-12): the required trip reason. */
  purpose?: Readonly<{ purpose: TripPurpose; note: string | null }> | null;
}>;

/**
 * Starts the actor's own trip, optionally for a supervised vehicle and one of
 * its open maintenance cards. A card fixes the vehicle.
 *
 * Driver scope: the vehicle comes from the assigned task (which also links its
 * maintenance card while the card is open), or else from a typed plate (the
 * registered vehicle, or a new one registered in the Driver's branch; user
 * decision 2026-12-10); the departure odometer is required. The destination
 * may be a place picked on the map. Starting from a new task moves it to
 * "in progress".
 */
export async function startMyTrip(
  actor: Actor,
  destination: TripDestination,
  origin: LatLng,
  links: StartLinks,
  scope: TripScope = "supervised",
): Promise<{ ok: true; tripNumber: number | null; cardId: string | null } | { ok: false; error: StartTripError; lastOdometerKm?: number }> {
  const client = createSupabaseAdminClient();
  if (scope === "driver") return startDriverTrip(client, actor, destination, origin, links);
  // Map-picked places are for Driver trips only.
  if (destination.type === "point") return { ok: false, error: "invalid" };
  if (links.assignedTaskId) return { ok: false, error: "task" };
  if (scope === "own" && links.cardId) return { ok: false, error: "card" };
  let vehicleId = links.vehicleId;
  if (links.cardId) {
    const { data, error } = await client.from("maintenance_cards").select("vehicle_id,status").eq("id", links.cardId).maybeSingle();
    if (error) throw new TripsStoreError("card", error.code);
    const card = data as { vehicle_id: string; status: string } | null;
    if (!card || card.status !== "open" || (vehicleId !== null && vehicleId !== card.vehicle_id)) return { ok: false, error: "card" };
    vehicleId = card.vehicle_id;
  }
  if (vehicleId) {
    // "own" (Worker) may link any vehicle of their own server-held branch (branch isolation, 2026-12-15).
    const allowed = scope === "own" ? null : await supervisedVehicleIds(client, actor);
    if (allowed !== null && !allowed.includes(vehicleId)) return { ok: false, error: links.cardId ? "card" : "vehicle" };
    if (allowed === null) {
      const ownBranch = actor.unrestricted ? null : await serverBranchOf(client, actor.id);
      let existsQuery = client.from("vehicles").select("id").eq("id", vehicleId);
      if (!actor.unrestricted) existsQuery = existsQuery.eq("branch_id", ownBranch ?? NO_ID);
      const exists = await existsQuery.maybeSingle();
      if (exists.error) throw new TripsStoreError("vehicle", exists.error.code);
      if (!exists.data) return { ok: false, error: "vehicle" };
    }
  }
  return insertTrip(actor, destination, origin, { vehicleId, cardId: links.cardId, expectedArrivalAt: links.expectedArrivalAt });
}

async function insertTrip(actor: Actor, destination: TripDestination, origin: LatLng, links: TripLinks) {
  try {
    const result = await startTrip(actor.id, destination, origin, links);
    return result.ok ? { ok: true as const, tripNumber: result.tripNumber, cardId: links.cardId } : result;
  } catch (error) {
    if (error instanceof TrackingStoreError && error.code === "23514") {
      // The odometer floor trigger (a reading recorded meanwhile) or another CHECK.
      return { ok: false as const, error: links.startOdometerKm != null ? "odometerBelowLast" as const : "invalid" as const };
    }
    throw error;
  }
}

async function startDriverTrip(client: Client, actor: Actor, destination: TripDestination, origin: LatLng, links: StartLinks) {
  const odometer = links.startOdometerKm ?? null;
  if (odometer === null) return { ok: false as const, error: "odometer" as const };
  if (!links.purpose) return { ok: false as const, error: "purpose" as const };
  if (destination.type === "point" && !isInServiceRegion(destination)) return { ok: false as const, error: "destination" as const };
  if (links.cardId) return { ok: false as const, error: "card" as const };
  let vehicleId = links.vehicleId;
  let cardId: string | null = null;
  let startTask = false;
  if (links.assignedTaskId) {
    const { data, error } = await client.from("assigned_tasks")
      .select("status,assignee_id,backup_id,vehicle_id,maintenance_card_id,card:maintenance_cards(status)")
      .eq("id", links.assignedTaskId).maybeSingle();
    if (error) throw new TripsStoreError("task", error.code);
    const task = data as unknown as { status: string; assignee_id: string; backup_id: string | null; vehicle_id: string | null; maintenance_card_id: string | null; card: { status: string } | null } | null;
    if (!task || (task.assignee_id !== actor.id && task.backup_id !== actor.id) || task.status === "completed" || !task.vehicle_id) return { ok: false as const, error: "task" as const };
    if (vehicleId !== null && vehicleId !== task.vehicle_id) return { ok: false as const, error: "vehicle" as const };
    vehicleId = task.vehicle_id;
    // The card is linked only while it is still open.
    cardId = task.maintenance_card_id && task.card?.status === "open" ? task.maintenance_card_id : null;
    startTask = task.status === "new";
  } else if (links.plate) {
    // Typed plate: the registered vehicle of the Driver's own branch, else registered now in that branch.
    // A plate of another branch is refused (branch isolation, user decision 2026-12-15).
    const resolved = await findOrRegisterVehicle(client, links.plate, links.branchId ?? null, (operation, code) => new TripsStoreError(operation, code));
    if (!resolved.ok) return { ok: false as const, error: resolved.error === "branch" ? "vehicleBranch" as const : resolved.error === "otherBranch" ? "plateOtherBranch" as const : "plate" as const };
    vehicleId = resolved.id;
  } else {
    if (!vehicleId || !links.branchId) return { ok: false as const, error: "vehicle" as const };
    const { data, error } = await client.from("vehicles").select("id").eq("id", vehicleId).eq("branch_id", links.branchId).maybeSingle();
    if (error) throw new TripsStoreError("vehicle", error.code);
    if (!data) return { ok: false as const, error: "vehicle" as const };
  }

  const last = await lastVehicleOdometer(client, vehicleId as string);
  if (last !== null && odometer < last) return { ok: false as const, error: "odometerBelowLast" as const, lastOdometerKm: last };

  const result = await insertTrip(actor, destination, origin, {
    vehicleId,
    cardId,
    expectedArrivalAt: links.expectedArrivalAt,
    startOdometerKm: odometer,
    assignedTaskId: links.assignedTaskId ?? null,
    purpose: links.purpose.purpose,
    purposeNote: links.purpose.note,
  });
  if (!result.ok && result.error === "odometerBelowLast") {
    // Rejected by the database floor (a reading was recorded meanwhile): report the current last reading.
    return { ok: false as const, error: "odometerBelowLast" as const, lastOdometerKm: (await lastVehicleOdometer(client, vehicleId as string)) ?? odometer };
  }
  if (result.ok && startTask && links.assignedTaskId) {
    // Best effort: the trip is saved; a task already moved by the backup person stays as it is.
    try {
      await advanceAssignment(actor.id, links.assignedTaskId, "new");
    } catch (error) {
      reportTripsError("taskStart", error);
    }
  }
  return result;
}

export type EndTripError = "odometer" | "noTrip";

/**
 * Ends the actor's open trip. Driver scope requires the arrival odometer,
 * not lower than the departure reading (also a database CHECK).
 */
export async function endMyTrip(actor: Actor, scope: TripScope, endOdometerKm: number | null): Promise<{ ok: true } | { ok: false; error: EndTripError }> {
  if (scope !== "driver") {
    await endTrip(actor.id);
    return { ok: true };
  }
  if (endOdometerKm === null) return { ok: false, error: "odometer" };
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("trips").select("start_odometer_km").eq("driver_id", actor.id).is("ended_at", null).maybeSingle();
  if (error) throw new TripsStoreError("openTrip", error.code);
  if (!data) return { ok: false, error: "noTrip" };
  const start = num((data as { start_odometer_km: number | string | null }).start_odometer_km);
  if (start !== null && endOdometerKm < start) return { ok: false, error: "odometer" };
  try {
    await endTrip(actor.id, endOdometerKm);
  } catch (caught) {
    if (caught instanceof TrackingStoreError && caught.code === "23514") return { ok: false, error: "odometer" };
    throw caught;
  }
  return { ok: true };
}
