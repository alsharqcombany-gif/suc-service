import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadScope, type Actor } from "@/features/maintenance/server";
import { activeZones, displayNames, fetchZoneRecords, startTrip, TrackingStoreError, type TripError } from "@/features/tracking/server";
import { distanceM, type LatLng } from "@/features/tracking/geo";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { estimateArrival, tripStatus, type MyTrip } from "./model";

/**
 * My Trips: the signed-in account's own trips (it traveled) and the trips of
 * vehicles it supervises (directly or through a branch it supervises).
 * Callers authorize `trips:own` first.
 *
 * Scope "own" (Worker, user decision 2026-12-09: a Worker may drive a vehicle
 * to pick up a client or go somewhere): only the account's own trips, any
 * vehicle may be linked, and no maintenance card.
 */
export type TripScope = "supervised" | "own";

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
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  vehicle: { plate_number: string; description: string | null; status: string; branch_id: string } | null;
  card: { card_number: number | string } | null;
};

const TRIP_COLUMNS = "id,trip_number,driver_id,vehicle_id,maintenance_card_id,origin,destination,branch_id,started_at,ended_at,expected_arrival_at,destination_latitude,destination_longitude,vehicle:vehicles(plate_number,description,status,branch_id),card:maintenance_cards(card_number)";

export type StartOptions = Readonly<{
  destinations: { type: "branch" | "center"; id: string; name: string }[];
  vehicles: { id: string; plate: string; description: string | null }[];
  cards: { id: string; number: number; vehicleId: string; centerId: string | null }[];
}>;

export type MyTripsData = Readonly<{
  trips: MyTrip[];
  branches: { id: string; name: string }[];
  activeTripId: string | null;
  start: StartOptions;
  generatedAt: string;
}>;

export async function loadMyTrips(actor: Actor, now: number = Date.now(), scope: TripScope = "supervised"): Promise<MyTripsData> {
  const client = createSupabaseAdminClient();
  // "own": no supervised vehicles, so only the account's own trips are listed.
  const vehicleIds = scope === "own" ? [] : await supervisedVehicleIds(client, actor);

  let query = client.from("trips").select(TRIP_COLUMNS).order("created_at", { ascending: false }).limit(500);
  if (vehicleIds !== null) {
    query = vehicleIds.length > 0 ? query.or(`driver_id.eq.${actor.id},vehicle_id.in.(${vehicleIds.join(",")})`) : query.eq("driver_id", actor.id);
  }
  let vehicleQuery = client.from("vehicles").select("id,plate_number,description,status").order("plate_number").limit(1000);
  if (vehicleIds !== null && scope === "supervised") vehicleQuery = vehicleIds.length > 0 ? vehicleQuery.in("id", vehicleIds) : vehicleQuery.eq("id", "00000000-0000-0000-0000-000000000000");
  const [trips, branches, zones, vehicles] = await Promise.all([
    query,
    client.from("branches").select("id,name").order("name").limit(1000),
    fetchZoneRecords(client),
    vehicleQuery,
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
      status: tripStatus({ endedAt: row.ended_at, expectedArrivalAt: row.expected_arrival_at }, stopped, now),
      remainingM,
      speedMps,
      estimatedArrivalAt: open ? estimateArrival(remainingM, speedMps, now) : null,
    };
  });

  // Open cards of supervised vehicles, to link a trip to the card it serves.
  let cardQuery = client.from("maintenance_cards").select("id,card_number,vehicle_id,maintenance_center_id").eq("status", "open").order("card_number", { ascending: false }).limit(1000);
  if (vehicleIds !== null) cardQuery = vehicleIds.length > 0 ? cardQuery.in("vehicle_id", vehicleIds) : cardQuery.eq("vehicle_id", "00000000-0000-0000-0000-000000000000");
  const cards = scope === "own" ? { data: [], error: null } : await cardQuery;
  if (cards.error) throw new TripsStoreError("cards", cards.error.code);

  const usedBranches = new Set(list.map((trip) => trip.branchId).filter(Boolean));
  return {
    trips: list,
    branches: ((branches.data ?? []) as { id: string; name: string }[]).filter((branch) => usedBranches.has(branch.id)),
    activeTripId: list.find((trip) => trip.isMine && trip.endedAt === null)?.id ?? null,
    start: {
      destinations: activeZones(zones).map(({ type, id, name }) => ({ type, id, name })),
      vehicles: ((vehicles.data ?? []) as { id: string; plate_number: string; description: string | null }[]).map((row) => ({ id: row.id, plate: row.plate_number, description: row.description })),
      cards: ((cards.data ?? []) as { id: string; card_number: number | string; vehicle_id: string; maintenance_center_id: string | null }[])
        .map((row) => ({ id: row.id, number: Number(row.card_number), vehicleId: row.vehicle_id, centerId: row.maintenance_center_id })),
    },
    generatedAt: new Date(now).toISOString(),
  };
}

export type StartTripError = TripError | "vehicle" | "card";

/**
 * Starts the actor's own trip, optionally for a supervised vehicle and one of
 * its open maintenance cards. A card fixes the vehicle.
 */
export async function startMyTrip(
  actor: Actor,
  destination: { type: "branch" | "center"; id: string },
  origin: LatLng,
  links: { vehicleId: string | null; cardId: string | null; expectedArrivalAt: string | null },
  scope: TripScope = "supervised",
): Promise<{ ok: true; tripNumber: number | null; cardId: string | null } | { ok: false; error: StartTripError }> {
  const client = createSupabaseAdminClient();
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
    // "own" may link any existing vehicle.
    const allowed = scope === "own" ? null : await supervisedVehicleIds(client, actor);
    if (allowed !== null && !allowed.includes(vehicleId)) return { ok: false, error: links.cardId ? "card" : "vehicle" };
    if (allowed === null) {
      const exists = await client.from("vehicles").select("id").eq("id", vehicleId).maybeSingle();
      if (exists.error) throw new TripsStoreError("vehicle", exists.error.code);
      if (!exists.data) return { ok: false, error: "vehicle" };
    }
  }
  try {
    const result = await startTrip(actor.id, destination, origin, { vehicleId, cardId: links.cardId, expectedArrivalAt: links.expectedArrivalAt });
    return result.ok ? { ok: true, tripNumber: result.tripNumber, cardId: links.cardId } : result;
  } catch (error) {
    if (error instanceof TrackingStoreError && error.code === "23514") return { ok: false, error: "invalid" };
    throw error;
  }
}
