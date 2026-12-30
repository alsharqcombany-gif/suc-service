import "server-only";
import { eventNow, fileKey, putFile, syncContext, takeBackFile } from "@/features/offline/context";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inChunks } from "@/lib/supabase/in-chunks";
import { signFiles } from "@/lib/supabase/signed-files";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ownOrSupervised, SCOPE_VEHICLE, withScope, type Scope } from "@/features/maintenance/scope";
import { loadScope, serverBranchOf, type Actor } from "@/features/maintenance/server";
import { activeZones, displayNames, endTrip, fetchZoneRecords, startTrip, TrackingStoreError, TRIP_VOICE_BUCKET, TRIP_VOICE_SECONDS, withPurposeVoice, type TripDestination, type TripError, type TripLinks } from "@/features/tracking/server";
import { distanceM, isInServiceRegion, type LatLng } from "@/features/tracking/geo";
import { findOrRegisterVehicle } from "@/features/vehicles/register";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { detectVoiceType } from "@/features/work/model";
import { acceptAssignment, advanceAssignment } from "@/features/assignments/server";
import { estimateArrival, needsTripScan, taskTripReady, NO_TRIP_FILTERS, TRIP_CURSOR, TRIP_PAGE_SIZE, tripMatches, tripStatsOf, tripStatus, type MyTrip, type TripAssignment, type TripFilters, type TripPurpose, type TripScopeKind, type TripStats } from "./model";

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

type TripRow = {
  id: string;
  created_at: string;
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
  purpose_voice_path?: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  vehicle: { plate_number: string; description: string | null; status: string; branch_id: string } | null;
  card: { card_number: number | string } | null;
};

const TRIP_COLUMNS = "id,created_at,trip_number,driver_id,vehicle_id,maintenance_card_id,origin,destination,branch_id,started_at,ended_at,expected_arrival_at,start_odometer_km,end_odometer_km,assigned_task_id,purpose,purpose_note,destination_latitude,destination_longitude,vehicle:vehicles(plate_number,description,status,branch_id),card:maintenance_cards(card_number)";

export type { TripAssignment };

export type StartOptions = Readonly<{
  destinations: { type: "branch" | "center"; id: string; name: string; lat: number; lng: number }[];
  /** The person's own branch: the destination map opens on it. */
  homeBranchId: string | null;
  vehicles: { id: string; plate: string; description: string | null }[];
  cards: { id: string; number: number; vehicleId: string; centerId: string | null }[];
  /** Driver scope only (empty otherwise). */
  assignments: TripAssignment[];
  /** Driver scope only: latest recorded odometer per offered vehicle (hint; the server re-checks). */
  lastOdometerKm: Record<string, number>;
}>;

export type TripCursor = Readonly<{ createdAt: string; id: string }>;

/**
 * One page of a trip list (server paging, 2026-12-17): `cursor` is where the next page starts
 * (`created_at|id` of the last trip read, which may be past the last one shown when filters
 * skipped some), null when nothing follows.
 */
export type TripPage = Readonly<{ items: MyTrip[]; hasMore: boolean; cursor: string | null }>;

export type MyTripsData = Readonly<{
  /** First page of the page's trip list, newest first (`TRIP_PAGE_SIZE`). */
  page: TripPage;
  /** Every open trip in scope (few: one per traveler), read fresh on every render. */
  open: MyTrip[];
  /** Ended trips in scope (exact; 0 when the page has no list). Also the list version: it changes only when a trip ends. */
  ended: number;
  /** Supervised scope: summary counts over every trip in scope; null otherwise. */
  stats: TripStats | null;
  branches: { id: string; name: string }[];
  activeTripId: string | null;
  start: StartOptions;
  /** Driver scope: whether the account has a server-held branch (its vehicle list comes from it). */
  branchSet: boolean;
  generatedAt: string;
}>;

const NO_ID = "00000000-0000-0000-0000-000000000000";

type AssignmentRow = {
  id: string; description: string; status: string; assignee_id: string; awaits_shift: boolean; scheduled_at: string | null; vehicle_id: string | null; maintenance_card_id: string | null;
  vehicle: { plate_number: string; description: string | null } | null;
  card: { card_number: number | string } | null;
};

/** Open tasks assigned to the person (responsible or backup) that carry a vehicle, oldest first. */
async function openVehicleAssignments(client: Client, userId: string): Promise<TripAssignment[]> {
  const { data, error } = await client.from("assigned_tasks")
    .select("id,description,status,assignee_id,awaits_shift,scheduled_at,vehicle_id,maintenance_card_id,vehicle:vehicles(plate_number,description),card:maintenance_cards(card_number)")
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
    canStart: taskTripReady(row, userId, Date.now()),
  }));
}

/** What a trip list reads in: the account, its scope, and caches shared by the reads of one request. */
type TripContext = {
  client: Client;
  actor: Actor;
  /** Vehicles whose trips are listed besides the account's own ("all": every trip, Developer). */
  vehicles: Scope;
  now: number;
  /** Branch names, read alongside the trips (awaited only when trips are built). */
  branchNames: Promise<Map<string, string>>;
  /** Tracking state and speed of open travelers already read in this request. */
  live: Map<string, { state: StateRow | undefined; speedMps: number | null }>;
};

type StateRow = { user_id: string; last_latitude: number | string | null; last_longitude: number | string | null; stop_started_at: string | null };

async function tripContext(client: Client, actor: Actor, scope: TripScope, now: number): Promise<TripContext> {
  const branchNames = Promise.resolve(client.from("branches").select("id,name").order("name").limit(1000)).then((branches) => {
    if (branches.error) throw new TripsStoreError("branches", branches.error.code);
    return new Map(((branches.data ?? []) as { id: string; name: string }[]).map((row) => [row.id, row.name]));
  });
  // Handled where it is awaited; this only keeps a failure from being reported as unhandled meanwhile.
  branchNames.catch(() => undefined);
  // "own" and "driver": no supervised vehicles, so only the account's own trips are listed.
  const vehicles = scope === "supervised" ? await loadScope(client, actor) : "none";
  return { client, actor, vehicles, now, branchNames, live: new Map() };
}

/** Trips in the context's scope: the account's own, plus its supervised vehicles' (all for the Developer). */
function scopedTrips(ctx: TripContext, voice: string) {
  const query = ctx.client.from("trips").select(`${TRIP_COLUMNS}${voice},${SCOPE_VEHICLE}`);
  if (ctx.vehicles === "all") return query;
  return withScope(query, ownOrSupervised(ctx.actor.id, ctx.vehicles));
}

/** How many ended trips are in scope. */
async function countTrips(ctx: TripContext): Promise<number> {
  let query = ctx.client.from("trips").select(`id,${SCOPE_VEHICLE}`, { count: "exact", head: true });
  if (ctx.vehicles !== "all") query = withScope(query, ownOrSupervised(ctx.actor.id, ctx.vehicles));
  const { count, error } = await query.not("ended_at", "is", null);
  if (error) throw new TripsStoreError("count", error.code);
  return count ?? 0;
}

/** Trip rows as shown: names, branch, and for open trips status, remaining distance, speed and ETA. */
async function buildTrips(ctx: TripContext, rows: readonly TripRow[]): Promise<MyTrip[]> {
  const { client, now } = ctx;
  const openTravelers = [...new Set(rows.filter((row) => row.ended_at === null).map((row) => row.driver_id))].filter((id) => !ctx.live.has(id));
  const [states, speeds, names, branchNames, voices] = await Promise.all([
    openTravelers.length
      ? inChunks<StateRow>(openTravelers, (chunk) => client.from("tracking_state").select("user_id,last_latitude,last_longitude,stop_started_at").in("user_id", chunk))
      : Promise.resolve({ data: [], error: null }),
    openTravelers.length
      ? client.rpc("latest_location_speeds", { p_since: new Date(now - 10 * 60_000).toISOString(), p_user_ids: openTravelers })
      : Promise.resolve({ data: [], error: null }),
    displayNames(client, [...new Set(rows.map((row) => row.driver_id))]),
    ctx.branchNames,
    signFiles(client, TRIP_VOICE_BUCKET, rows.map((row) => row.purpose_voice_path), TRIP_VOICE_SECONDS),
  ]);
  if (states.error) throw new TripsStoreError("states", states.error.code);
  if (speeds.error) reportTripsError("speeds", new TripsStoreError("speeds", speeds.error.code));
  const stateByUser = new Map(((states.data ?? []) as StateRow[]).map((row) => [row.user_id, row]));
  const speedByUser = new Map<string, number | null>();
  for (const row of (speeds.error ? [] : speeds.data ?? []) as { user_id: string; speed_mps: number | string | null }[]) {
    if (!speedByUser.has(row.user_id)) speedByUser.set(row.user_id, num(row.speed_mps));
  }
  for (const id of openTravelers) ctx.live.set(id, { state: stateByUser.get(id), speedMps: speedByUser.get(id) ?? null });

  return rows.map((row) => {
    const open = row.ended_at === null;
    const live = open ? ctx.live.get(row.driver_id) : undefined;
    const state = live?.state;
    const position = state && state.last_latitude !== null && state.last_longitude !== null ? { lat: Number(state.last_latitude), lng: Number(state.last_longitude) } : null;
    const target = row.destination_latitude !== null && row.destination_longitude !== null ? { lat: Number(row.destination_latitude), lng: Number(row.destination_longitude) } : null;
    const remainingM = open && position && target ? Math.round(distanceM(position, target)) : open ? null : 0;
    const speedMps = open ? live?.speedMps ?? null : null;
    // A stop counts only once it has lasted the configured stop time.
    const stopped = open && state?.stop_started_at !== null && state?.stop_started_at !== undefined
      && now - Date.parse(state.stop_started_at) >= TRACKING_CONFIG.stopMinDurationMs;
    const branchId = row.vehicle?.branch_id ?? row.branch_id;
    return {
      id: row.id,
      number: Number(row.trip_number),
      travelerId: row.driver_id,
      traveler: names.get(row.driver_id)?.name ?? "—",
      isMine: row.driver_id === ctx.actor.id,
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
      purposeVoiceUrl: voices.urls.get(row.purpose_voice_path ?? "") ?? null,
      purposeVoiceGone: voices.gone.has(row.purpose_voice_path ?? ""),
      status: tripStatus({ endedAt: row.ended_at, expectedArrivalAt: row.expected_arrival_at }, stopped, now),
      remainingM,
      speedMps,
      estimatedArrivalAt: open ? estimateArrival(remainingM, speedMps, now) : null,
    };
  });
}

/** Every open trip in scope, newest first (one per traveler at most, by a unique index). */
async function openTripRows(ctx: TripContext): Promise<TripRow[]> {
  const { data, error } = await withPurposeVoice((voice) => scopedTrips(ctx, voice).is("ended_at", null)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1000));
  if (error) throw new TripsStoreError("open", error.code);
  return (data ?? []) as unknown as TripRow[];
}

/** Up to `limit` trip rows in scope after `after`, newest first, with the filters a SQL condition gives exactly (status). */
async function listRows(ctx: TripContext, filters: TripFilters, after: TripCursor | null, limit: number): Promise<TripRow[]> {
  const { data, error } = await withPurposeVoice((voice) => {
    let query = scopedTrips(ctx, voice);
    if (filters.status === "completed") query = query.not("ended_at", "is", null);
    else if (filters.status !== "") query = query.is("ended_at", null);
    if (after) query = query.or(`created_at.lt."${after.createdAt}",and(created_at.eq."${after.createdAt}",id.lt.${after.id})`);
    return query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit);
  });
  if (error) throw new TripsStoreError("list", error.code);
  return (data ?? []) as unknown as TripRow[];
}

/** A page from rows read one past it: the first `limit` rows, and where the next page starts. */
function pageOf(rows: readonly TripRow[], limit: number, built: ReadonlyMap<string, MyTrip>): TripPage {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  const hasMore = rows.length > limit && last !== undefined;
  return { items: shown.map((row) => built.get(row.id) as MyTrip), hasMore, cursor: hasMore ? tripCursorOf(last) : null };
}

/** Rows read per query when filters are applied to built trips. */
const SCAN_BATCH = 200;
/** Rows read in one request before a page with at least one match is returned (the rest on "Load more"). */
const SCAN_BUDGET = 1000;

export function tripCursorOf(row: { created_at: string; id: string }): string {
  return `${row.created_at}|${row.id}`;
}

export function parseTripCursor(value: unknown): TripCursor | null {
  const match = typeof value === "string" ? TRIP_CURSOR.exec(value) : null;
  return match ? { createdAt: match[1], id: match[2].toLowerCase() } : null;
}

/**
 * A page of the trip list in scope, newest first (`created_at`, then `id`, so equal times keep one
 * order and pages never skip or repeat a trip), after `after`. Filters that a plain SQL condition
 * gives exactly run in SQL; the others (text, branch, open statuses) run on the built trips with
 * the same `tripMatches` the page used, reading further rows until the page is full.
 */
async function tripPage(ctx: TripContext, filters: TripFilters, after: TripCursor | null, limit: number): Promise<TripPage> {
  const scan = needsTripScan(filters);
  const items: MyTrip[] = [];
  let cursor = after;
  let read = 0;
  for (;;) {
    const batch = scan ? SCAN_BATCH : limit + 1;
    const rows = await listRows(ctx, filters, cursor, batch);
    if (!scan) {
      const shown = rows.slice(0, limit);
      const built = await buildTrips(ctx, shown);
      return pageOf(rows, limit, new Map(built.map((trip) => [trip.id, trip])));
    }
    const built = await buildTrips(ctx, rows);
    for (let index = 0; index < rows.length; index += 1) {
      if (!tripMatches(built[index], filters)) continue;
      items.push(built[index]);
      if (items.length === limit) {
        const more = index < rows.length - 1 || rows.length === batch;
        return { items, hasMore: more, cursor: more ? tripCursorOf(rows[index]) : null };
      }
    }
    read += rows.length;
    if (rows.length < batch) return { items, hasMore: false, cursor: null };
    cursor = parseTripCursor(tripCursorOf(rows[rows.length - 1]));
    if (items.length > 0 && read >= SCAN_BUDGET) return { items, hasMore: true, cursor: tripCursorOf(rows[rows.length - 1]) };
  }
}

/** The next page of a trip list (server action "Load more"); `after` is the page's cursor. */
export async function loadTripPage(actor: Actor, scope: TripScope, filters: TripFilters, after: TripCursor | null, limit: number = TRIP_PAGE_SIZE, now: number = Date.now()): Promise<TripPage> {
  const ctx = await tripContext(createSupabaseAdminClient(), actor, scope, now);
  return tripPage(ctx, filters, after, limit);
}

/**
 * `branchId` is the caller's server-held branch; it is used only by the
 * "driver" scope, whose own-choice vehicles are the vehicles of that branch.
 * `list`: the filters of the first page (the Driver dashboard lists ended trips under the ongoing one).
 */
export async function loadMyTrips(actor: Actor, now: number = Date.now(), scope: TripScope = "supervised", branchId: string | null = null, list: TripFilters = NO_TRIP_FILTERS, pageSize: number = TRIP_PAGE_SIZE, roomForOwnOpen = false): Promise<MyTripsData> {
  const client = createSupabaseAdminClient();
  const ctx = await tripContext(client, actor, scope, now);
  const supervised = ctx.vehicles;

  let vehicleQuery = client.from("vehicles").select("id,plate_number,description,status,branch_id").order("plate_number").limit(1000);
  if (scope === "supervised" && supervised !== "all") {
    vehicleQuery = vehicleQuery.eq("branch_id", supervised === "none" ? NO_ID : supervised.branchId);
    if (supervised !== "none" && !supervised.headsBranch) vehicleQuery = vehicleQuery.eq("supervisor_id", supervised.supervisorId);
  }
  if (scope === "driver") vehicleQuery = vehicleQuery.eq("branch_id", branchId ?? NO_ID);
  // A Worker's trips may link only vehicles of their own server-held branch (branch isolation, 2026-12-15).
  if (scope === "own" && !actor.unrestricted) vehicleQuery = vehicleQuery.eq("branch_id", (await serverBranchOf(client, actor.id)) ?? NO_ID);
  // Open cards of supervised vehicles, to link a trip to the card it serves.
  let cardQuery = client.from("maintenance_cards").select("id,card_number,vehicle_id,maintenance_center_id,vehicle:vehicles!vehicle_id!inner(id)").eq("status", "open").order("card_number", { ascending: false }).limit(1000);
  if (supervised !== "all") {
    cardQuery = cardQuery.eq("vehicle.branch_id", supervised === "none" ? NO_ID : supervised.branchId);
    if (supervised !== "none" && !supervised.headsBranch) cardQuery = cardQuery.eq("vehicle.supervisor_id", supervised.supervisorId);
  }
  // The open trips and the list's first page are read together (pageSize 0: no list, the Driver's vehicle page);
  // a first page with text or branch filters is read after, through `tripPage`.
  const sqlPage = pageSize > 0 && !needsTripScan(list);
  const [openRows, pageRows, ended, zones, vehicles, assignments, cards] = await Promise.all([
    openTripRows(ctx),
    sqlPage ? listRows(ctx, list, null, pageSize + 1) : Promise.resolve([] as TripRow[]),
    pageSize > 0 ? countTrips(ctx) : Promise.resolve(0),
    fetchZoneRecords(client),
    vehicleQuery,
    scope === "driver" ? openVehicleAssignments(client, actor.id) : Promise.resolve([]),
    scope !== "supervised" ? Promise.resolve({ data: [], error: null }) : cardQuery,
  ]);
  if (vehicles.error) throw new TripsStoreError("vehicles", vehicles.error.code);
  if (cards.error) throw new TripsStoreError("cards", cards.error.code);
  const vehicleRows = (vehicles.data ?? []) as { id: string; plate_number: string; description: string | null; branch_id: string | null }[];
  const unique = new Map([...openRows, ...pageRows].map((row) => [row.id, row]));
  const built = new Map((await buildTrips(ctx, [...unique.values()])).map((trip) => [trip.id, trip]));
  const open = openRows.map((row) => built.get(row.id) as MyTrip);
  // The Driver dashboard shows the ongoing trip above the list, in the same first batch.
  const size = roomForOwnOpen && open.some((trip) => trip.isMine) ? pageSize - 1 : pageSize;
  const page: TripPage = pageSize === 0 ? { items: [], hasMore: false, cursor: null }
    : sqlPage ? pageOf(pageRows, size, built) : await tripPage(ctx, list, null, size);

  const offeredVehicles = scope === "driver"
    ? [...new Set([...vehicleRows.map((row) => row.id), ...assignments.map((task) => task.vehicleId)])]
    : [];
  const lastOdometerKm = await lastOdometers(client, offeredVehicles);

  // Branch filter: the branches of the vehicles in scope and of the trips read (the list is paged).
  const usedBranches = new Set<string | null>([...vehicleRows.map((row) => row.branch_id), ...open.map((trip) => trip.branchId), ...page.items.map((trip) => trip.branchId)]);
  return {
    page,
    open,
    ended,
    stats: scope === "supervised" ? tripStatsOf(open, ended) : null,
    branches: [...(await ctx.branchNames)].filter(([id]) => usedBranches.has(id)).map(([id, name]) => ({ id, name })),
    activeTripId: open.find((trip) => trip.isMine)?.id ?? null,
    start: {
      destinations: activeZones(zones).map(({ type, id, name, lat, lng }) => ({ type, id, name, lat, lng })),
      homeBranchId: branchId,
      vehicles: vehicleRows.map((row) => ({ id: row.id, plate: row.plate_number, description: row.description })),
      cards: ((cards.data ?? []) as { id: string; card_number: number | string; vehicle_id: string; maintenance_center_id: string | null }[])
        .map((row) => ({ id: row.id, number: Number(row.card_number), vehicleId: row.vehicle_id, centerId: row.maintenance_center_id })),
      assignments,
      lastOdometerKm,
    },
    branchSet: branchId !== null,
    generatedAt: new Date(now).toISOString(),
  };
}

/**
 * The Driver dashboard's own trips besides the open one (2026-12-17, instead of reading the whole
 * log): every trip ended in [dayStart, dayEnd) and the `latest` most recently ended. `driverSummary`
 * gives the same figures from these as from the whole log.
 */
export async function loadDriverSummaryTrips(actor: Actor, now: number, dayStart: string, dayEnd: string, latest: number): Promise<MyTrip[]> {
  const client = createSupabaseAdminClient();
  const ctx = await tripContext(client, actor, "driver", now);
  const [today, recent] = await Promise.all([
    withPurposeVoice((voice) => scopedTrips(ctx, voice).gte("ended_at", dayStart).lt("ended_at", dayEnd).order("ended_at", { ascending: false }).order("id", { ascending: false }).limit(1000)),
    withPurposeVoice((voice) => scopedTrips(ctx, voice).not("ended_at", "is", null).order("ended_at", { ascending: false }).order("id", { ascending: false }).limit(latest)),
  ]);
  if (today.error) throw new TripsStoreError("driverToday", today.error.code);
  if (recent.error) throw new TripsStoreError("driverRecent", recent.error.code);
  const rows = new Map<string, TripRow>();
  for (const row of [...(today.data ?? []), ...(recent.data ?? [])] as unknown as TripRow[]) rows.set(row.id, row);
  return buildTrips(ctx, [...rows.values()]);
}

/** Start time of the account's latest trip with a vehicle (one vehicle, or any); null when none. */
export async function latestOwnVehicleTrip(actor: Actor, vehicleId: string | null): Promise<{ vehicleId: string; startedAt: string | null } | null> {
  let query = createSupabaseAdminClient().from("trips").select("vehicle_id,started_at").eq("driver_id", actor.id);
  query = vehicleId ? query.eq("vehicle_id", vehicleId) : query.not("vehicle_id", "is", null);
  const { data, error } = await query.order("started_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new TripsStoreError("latestVehicleTrip", error.code);
  const row = data as { vehicle_id: string; started_at: string | null } | null;
  return row ? { vehicleId: row.vehicle_id, startedAt: row.started_at } : null;
}

export type StartTripError = TripError | "vehicle" | "card" | "odometer" | "odometerBelowLast" | "task" | "destination" | "plate" | "vehicleBranch" | "plateOtherBranch" | "purpose" | "voice";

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
  // One row per vehicle from the database (2026-12-17, migration 20261217100000) instead of every trip with a reading.
  const latest = await client.rpc("vehicle_last_odometers", { p_vehicle_ids: [...vehicleIds] });
  if (!latest.error) {
    return Object.fromEntries(((latest.data ?? []) as { vehicle_id: string; odometer_km: number | null }[])
      .filter((row) => row.odometer_km !== null).map((row) => [row.vehicle_id, Number(row.odometer_km)]));
  }
  if (latest.error.code !== "PGRST202" && latest.error.code !== "42883") throw new TripsStoreError("odometers", latest.error.code);
  // Until the function is applied: the trips with a reading, highest per vehicle here.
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
  /** The trip's id when it was started on the device without a connection. */
  tripId?: string;
  /** Driver scope (2026-12-12): the required trip reason. */
  purpose?: Readonly<{ purpose: TripPurpose; note: string | null }> | null;
  /** Driver scope (2026-12-30): the reason for "other" as a recording, already checked to be one. */
  purposeVoice?: Uint8Array | null;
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
  if (links.tripId) {
    // An earlier request may have started it already.
    const earlier = await client.from("trips").select("driver_id,trip_number,maintenance_card_id").eq("id", links.tripId).maybeSingle();
    if (earlier.error) throw new TripsStoreError("earlier", earlier.error.code);
    const found = earlier.data as { driver_id: string; trip_number: number | string; maintenance_card_id: string | null } | null;
    if (found) return found.driver_id === actor.id ? { ok: true, tripNumber: Number(found.trip_number), cardId: found.maintenance_card_id } : { ok: false, error: "invalid" };
  }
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
    const allowed = scope === "own" ? "all" : await loadScope(client, actor);
    if (allowed === "none") return { ok: false, error: links.cardId ? "card" : "vehicle" };
    if (allowed !== "all") {
      let query = client.from("vehicles").select("id").eq("id", vehicleId).eq("branch_id", allowed.branchId);
      if (!allowed.headsBranch) query = query.eq("supervisor_id", allowed.supervisorId);
      const { data, error } = await query.maybeSingle();
      if (error) throw new TripsStoreError("vehicle", error.code);
      if (!data) return { ok: false, error: links.cardId ? "card" : "vehicle" };
    } else {
      const ownBranch = actor.unrestricted ? null : await serverBranchOf(client, actor.id);
      let existsQuery = client.from("vehicles").select("id").eq("id", vehicleId);
      if (!actor.unrestricted) existsQuery = existsQuery.eq("branch_id", ownBranch ?? NO_ID);
      const exists = await existsQuery.maybeSingle();
      if (exists.error) throw new TripsStoreError("vehicle", exists.error.code);
      if (!exists.data) return { ok: false, error: "vehicle" };
    }
  }
  return insertTrip(actor, destination, origin, { vehicleId, cardId: links.cardId, expectedArrivalAt: links.expectedArrivalAt, tripId: links.tripId });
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
  let acceptTask = false;
  if (links.assignedTaskId) {
    const { data, error } = await client.from("assigned_tasks")
      .select("status,assignee_id,backup_id,accept_by,accepted_at,awaits_shift,scheduled_at,vehicle_id,maintenance_card_id,card:maintenance_cards(status)")
      .eq("id", links.assignedTaskId).maybeSingle();
    if (error) throw new TripsStoreError("task", error.code);
    const task = data as unknown as { status: string; assignee_id: string; backup_id: string | null; accept_by: string | null; accepted_at: string | null; awaits_shift: boolean; scheduled_at: string | null; vehicle_id: string | null; maintenance_card_id: string | null; card: { status: string } | null } | null;
    if (!task || (task.assignee_id !== actor.id && task.backup_id !== actor.id) || task.status === "completed" || !task.vehicle_id) return { ok: false as const, error: "task" as const };
    // Not before the responsible person's shift, nor before the task's start time.
    if (!taskTripReady(task, actor.id, eventNow())) return { ok: false as const, error: "task" as const };
    if (vehicleId !== null && vehicleId !== task.vehicle_id) return { ok: false as const, error: "vehicle" as const };
    vehicleId = task.vehicle_id;
    // The card is linked only while it is still open.
    cardId = task.maintenance_card_id && task.card?.status === "open" ? task.maintenance_card_id : null;
    startTask = task.status === "new";
    acceptTask = startTask && task.accept_by !== null && task.accepted_at === null && task.assignee_id === actor.id;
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

  // Before anything is changed: a recording that cannot be stored stops the start, and the reason is never lost.
  const voice = links.purposeVoice ? await storePurposeVoice(client, actor.id, links.purposeVoice) : null;
  const takeBack = async () => { if (voice) await takeBackFile(client, TRIP_VOICE_BUCKET, voice.path); };

  // Starting the trip of a task offered to this Driver accepts it; refused when it already went to someone else.
  if (acceptTask && links.assignedTaskId && !(await acceptAssignment(actor.id, links.assignedTaskId)).ok) {
    await takeBack();
    return { ok: false as const, error: "task" as const };
  }

  const result = await insertTrip(actor, destination, origin, {
    vehicleId,
    cardId,
    expectedArrivalAt: links.expectedArrivalAt,
    startOdometerKm: odometer,
    assignedTaskId: links.assignedTaskId ?? null,
    purpose: links.purpose.purpose,
    purposeNote: links.purpose.note,
    purposeVoice: voice,
    tripId: links.tripId,
  });
  if (!result.ok) await takeBack();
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

/** Stores the recorded reason of a trip in the traveler's folder. The caller checked that it is a recording. */
async function storePurposeVoice(client: Client, userId: string, bytes: Uint8Array): Promise<NonNullable<TripLinks["purposeVoice"]>> {
  const type = detectVoiceType(bytes);
  if (!type) throw new TripsStoreError("voiceType", undefined);
  const path = `${userId}/trips/${fileKey()}.${type.extension}`;
  const failed = await putFile(client, TRIP_VOICE_BUCKET, path, bytes, type.contentType);
  if (failed) throw new TripsStoreError("voiceUpload", failed);
  return { path, contentType: type.contentType, size: bytes.byteLength };
}

export type EndTripError = "odometer" | "noTrip" | "tripClosed";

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

/** A trip open this long is closed by the database, whatever anybody did (`trip_monitor_run`). */
const AUTO_CLOSE_MS = TRACKING_CONFIG.autoCloseTripHours * 60 * 60_000;

/**
 * Ends one trip of the actor's that ended while the device had no connection, at the time it ended. By now the
 * database may have closed it because it heard nothing for five hours: the arrival is then recorded on it, and the
 * closing time corrected when the trip really ended earlier. A trip a department closed stays as they left it.
 */
export async function endRecordedTrip(actor: Actor, scope: TripScope, tripId: string, endOdometerKm: number | null): Promise<{ ok: true } | { ok: false; error: EndTripError }> {
  if (scope === "driver" && endOdometerKm === null) return { ok: false, error: "odometer" };
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("trips").select("started_at,ended_at,close_reason,start_odometer_km,end_odometer_km").eq("id", tripId).eq("driver_id", actor.id).maybeSingle();
  if (error) throw new TripsStoreError("recordedTrip", error.code);
  const trip = data as { started_at: string | null; ended_at: string | null; close_reason: string | null; start_odometer_km: number | string | null; end_odometer_km: number | string | null } | null;
  if (!trip || !trip.started_at) return { ok: false, error: "noTrip" };
  const reading = scope === "driver" ? endOdometerKm : null;
  if (trip.ended_at !== null && trip.close_reason !== "auto") {
    // Ended by an earlier request whose answer was lost, or by a department meanwhile.
    return trip.close_reason === null && (syncContext()?.replay || num(trip.end_odometer_km) === reading) ? { ok: true } : { ok: false, error: "tripClosed" };
  }
  const start = num(trip.start_odometer_km);
  if (reading !== null && start !== null && reading < start) return { ok: false, error: "odometer" };
  const started = Date.parse(trip.started_at);
  const ended = Math.max(eventNow(), started);
  const auto = ended - started >= AUTO_CLOSE_MS;
  const patch = {
    ended_at: new Date(auto ? started + AUTO_CLOSE_MS : ended).toISOString(),
    close_reason: auto ? "auto" : null,
    ...(reading !== null ? { end_odometer_km: reading } : {}),
  };
  const own = client.from("trips").update(patch).eq("id", tripId).eq("driver_id", actor.id);
  const updated = await (trip.ended_at === null ? own.is("ended_at", null) : own.eq("close_reason", "auto")).select("id");
  if (updated.error) {
    if (updated.error.code === "23514") return { ok: false, error: "odometer" };
    throw new TripsStoreError("endRecorded", updated.error.code);
  }
  if ((updated.data ?? []).length !== 1) return { ok: false, error: "tripClosed" };
  const state = await client.from("tracking_state").update({ deviated: false }).eq("user_id", actor.id);
  if (state.error) reportTripsError("endRecordedState", new TripsStoreError("endRecordedState", state.error.code));
  return { ok: true };
}
