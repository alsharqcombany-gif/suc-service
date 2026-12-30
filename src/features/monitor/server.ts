import "server-only";
import type { VehicleService } from "@/features/vehicle-service/model";
import { listVehicleServices, reportServiceError } from "@/features/vehicle-service/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { DRIVER_TRAVELER_ROLES, STAFF_TRAVELER_ROLES, type SystemRoleKey, type TravelerRole } from "@/lib/roles";
import { listBranchOptions, listCards, listCenterOptions, loadCardDetail, type Actor, type BranchOption, type CardDetail, type CenterOption } from "@/features/maintenance/server";
import type { CardSummary, HoldReason, Stage } from "@/features/maintenance/model";
import { savedIds } from "@/features/saved/server";
import { displayNames } from "@/features/tracking/server";
import { loadWorkshop, loadWorkshops, type WorkshopDetail, type WorkshopsWorkspace } from "@/features/workshops/server";
import { buildVehicleRows, withoutMoney, type VehicleRecord, type VehicleRow, type VehicleStatus } from "./model";
import { ACTIVITY_PAGE_SIZE, parsePeriod, type DashboardCard, type DashboardPeriod, type DashboardCenter, type DashboardEvent, type DashboardVehicle } from "./dashboard";
import { delayedVehicleIds, listDecidedExtensions, listEscalationsPage, listOpenDelays, listPendingExtensions, loadCardDelays, reportDelayError, type CardDelays } from "@/features/delays/server";
import { ESCALATIONS_PAGE_SIZE, type Delay, type DelayPage, type ExtensionRequest } from "@/features/delays/model";
import { adminDashboardSummary, adminFinancialSummary, netCardPayments, type AdminDashboardSummary, type AdminFinancialSummary, type CardPaymentEntry, type VaultFunds } from "./admin-dashboard";
import { completionWindows } from "./operations";
import { loadOperationResults } from "./operations-server";
import { authorize } from "@/features/auth/session";
import { hasPermission, monitorsTraveler, resolveRoleFromAppMetadata, travelerRolesFor } from "@/features/auth/permissions";
import { readAll } from "@/lib/supabase/read-all";
import { loadAccounts } from "@/features/auth/account-directory";

/**
 * Follow-up fleet monitoring: read-only views of every branch's vehicles,
 * maintenance cards, and workshops (user decision 2026-12-07). Callers
 * authorize `fleet:view`. Nothing here writes. Money is removed unless the
 * viewer holds `reports:financial` (`showMoney`).
 */

/**
 * `travelers`: the traveler roles whose trips the viewer may see (`travelerRolesFor`, 2026-12-22).
 * Follow-up sees Supervisors' and Workers' trips on vehicles, never a Driver's.
 */
export type Viewer = Readonly<{ id: string; showMoney: boolean; travelers: readonly TravelerRole[]; role: SystemRoleKey | null }>;

export class MonitorStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`monitor ${operation} failed (${code ?? "unknown"})`);
    this.name = "MonitorStoreError";
    this.code = code;
  }
}

export function reportMonitorError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `monitor:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

/** Every branch: the maintenance and workshop readers use their unrestricted scope for monitoring. */
function actorOf(viewer: Viewer): Actor {
  return { id: viewer.id, unrestricted: true };
}

const money = <T extends Pick<CardSummary, "estimatedCost" | "actualCost">>(viewer: Viewer, cards: readonly T[]): T[] =>
  viewer.showMoney ? [...cards] : cards.map(withoutMoney);

type VehicleDbRow = { id: string; plate_number: string; description: string | null; status: VehicleStatus; branch_id: string; supervisor_id: string | null; updated_at: string; branch: { name: string } | null };

const VEHICLE_COLUMNS = "id,plate_number,description,status,branch_id,supervisor_id,updated_at,branch:branches(name)";

async function toRecords(rows: readonly VehicleDbRow[]): Promise<VehicleRecord[]> {
  const ids = [...new Set(rows.map((row) => row.supervisor_id).filter((id): id is string => id !== null))];
  const names = await displayNames(createSupabaseAdminClient(), ids);
  return rows.map((row) => ({
    id: row.id,
    plate: row.plate_number,
    description: row.description,
    status: row.status,
    branchId: row.branch_id,
    branchName: row.branch?.name ?? "—",
    supervisorId: row.supervisor_id,
    supervisorName: row.supervisor_id ? names.get(row.supervisor_id)?.name ?? null : null,
    updatedAt: row.updated_at,
  }));
}

export type VehiclesWorkspace = Readonly<{ vehicles: VehicleRow[]; cards: CardSummary[]; savedCards: string[]; branches: BranchOption[]; centers: CenterOption[]; generatedAt: string }>;

export async function loadVehiclesWorkspace(viewer: Viewer, now: number = Date.now()): Promise<VehiclesWorkspace> {
  const client = createSupabaseAdminClient();
  const [vehicles, cards, savedVehicles, savedCards, branches, centers] = await Promise.all([
    readAll((from, to) => client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").order("id").range(from, to)),
    listCards(client, actorOf(viewer)),
    savedIds(viewer.id, "vehicle"),
    savedIds(viewer.id, "maintenance_card"),
    listBranchOptions(client),
    listCenterOptions(client),
  ]);
  if (vehicles.error) throw new MonitorStoreError("vehicles", vehicles.error.code);
  const records = await toRecords((vehicles.data ?? []) as unknown as VehicleDbRow[]);
  return {
    vehicles: buildVehicleRows(records, cards, savedVehicles, now),
    cards: money(viewer, cards),
    savedCards: [...savedCards],
    branches,
    centers,
    generatedAt: new Date(now).toISOString(),
  };
}

export type VehicleEvent = Readonly<{ id: number; cardId: string; cardNumber: number; kind: string; fromStage: Stage | null; toStage: Stage | null; holdReason: HoldReason | null; actor: string; createdAt: string }>;
export type VehicleTrip = Readonly<{ id: string; number: number | null; traveler: string; destination: string | null; startedAt: string | null; endedAt: string | null }>;

export type VehicleDetail = Readonly<{
  vehicle: VehicleRow;
  supervisorBranch: string | null;
  cards: CardSummary[];
  savedCards: string[];
  events: VehicleEvent[];
  trips: VehicleTrip[];
  /** Periodic service by the odometer (2026-12-29); null: could not be read. */
  service: VehicleService | null;
  generatedAt: string;
}>;

/** Card events read for a vehicle's record; the page shows them in batches with "Load more" (user request 2026-12-17). */
const VEHICLE_EVENTS_LIMIT = 60;

export async function loadVehicleDetail(viewer: Viewer, vehicleId: string, now: number = Date.now()): Promise<VehicleDetail | null> {
  const client = createSupabaseAdminClient();
  const vehicle = await client.from("vehicles").select(VEHICLE_COLUMNS).eq("id", vehicleId).maybeSingle();
  if (vehicle.error) throw new MonitorStoreError("vehicle", vehicle.error.code);
  if (!vehicle.data) return null;
  const plate = (vehicle.data as unknown as VehicleDbRow).plate_number;
  const [records, cards, savedVehicles, savedCards, services] = await Promise.all([
    toRecords([vehicle.data as unknown as VehicleDbRow]),
    listCards(client, actorOf(viewer), { vehicleId }),
    savedIds(viewer.id, "vehicle"),
    savedIds(viewer.id, "maintenance_card"),
    listVehicleServices([{ id: vehicleId, plate }]).catch((error: unknown) => { reportServiceError("vehicle", error); return null; }),
  ]);
  const cardIds = cards.map((card) => card.id);
  const visible = cardIds.length ? visibleEventsFilter(await hiddenTripActors(client, viewer.travelers)) : null;
  const vehicleEvents = () => {
    const query = client.from("maintenance_card_events").select("id,card_id,kind,from_stage,to_stage,hold_reason,actor_id,created_at").in("card_id", cardIds);
    return (visible ? query.or(visible) : query).order("created_at", { ascending: false }).limit(VEHICLE_EVENTS_LIMIT);
  };
  const [events, trips] = await Promise.all([
    cardIds.length
      ? vehicleEvents()
      : Promise.resolve({ data: [], error: null }),
    client.from("trips").select("id,trip_number,driver_id,destination,started_at,ended_at")
      .in("traveler_role", viewer.travelers.length > 0 ? [...viewer.travelers] : ["-"])
      .or(cardIds.length ? `vehicle_id.eq.${vehicleId},maintenance_card_id.in.(${cardIds.join(",")})` : `vehicle_id.eq.${vehicleId}`)
      .order("created_at", { ascending: false }).limit(10),
  ]);
  if (events.error) throw new MonitorStoreError("events", events.error.code);
  if (trips.error) throw new MonitorStoreError("trips", trips.error.code);
  type EventRow = { id: number; card_id: string; kind: string; from_stage: Stage | null; to_stage: Stage | null; hold_reason: HoldReason | null; actor_id: string | null; created_at: string };
  type TripRow = { id: string; trip_number: number | null; driver_id: string; destination: string | null; started_at: string | null; ended_at: string | null };
  const eventRows = (events.data ?? []) as EventRow[];
  const tripRows = (trips.data ?? []) as TripRow[];
  const supervisorId = records[0].supervisorId;
  const names = await displayNames(client, [...new Set([
    ...eventRows.map((row) => row.actor_id),
    ...tripRows.map((row) => row.driver_id),
    supervisorId,
  ].filter((id): id is string => typeof id === "string"))]);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : "—");
  const numberOf = new Map(cards.map((card) => [card.id, card.number]));
  return {
    vehicle: buildVehicleRows(records, cards, savedVehicles, now)[0],
    supervisorBranch: supervisorId ? names.get(supervisorId)?.branch ?? null : null,
    cards: money(viewer, cards),
    service: services?.[0] ?? null,
    savedCards: cardIds.filter((id) => savedCards.has(id)),
    events: eventRows.map((row) => ({ id: row.id, cardId: row.card_id, cardNumber: numberOf.get(row.card_id) ?? 0, kind: row.kind, fromStage: row.from_stage, toStage: row.to_stage, holdReason: row.hold_reason, actor: name(row.actor_id), createdAt: row.created_at })),
    trips: tripRows.map((row) => ({ id: row.id, number: row.trip_number === null ? null : Number(row.trip_number), traveler: name(row.driver_id), destination: row.destination, startedAt: row.started_at, endedAt: row.ended_at })),
    generatedAt: new Date(now).toISOString(),
  };
}

export type MonitorCard = Readonly<{
  card: CardDetail;
  saved: boolean;
  centers: CenterOption[];
  generatedAt: string;
  /** The card's delay monitoring (open delay, history, extension requests); null when it could not be read. */
  delays: CardDelays | null;
}>;

export async function loadMonitorCard(viewer: Viewer, cardId: string): Promise<MonitorCard | null> {
  const client = createSupabaseAdminClient();
  const [card, saved, centers, delays] = await Promise.all([
    loadCardDetail(actorOf(viewer), cardId, viewer.travelers),
    savedIds(viewer.id, "maintenance_card"),
    listCenterOptions(client),
    loadCardDelays(cardId).catch((error: unknown) => { reportDelayError("card", error); return null; }),
  ]);
  if (!card) return null;
  const visible: CardDetail = viewer.showMoney ? card : { ...withoutMoney(card), paid: 0 };
  const now = Date.now();
  return {
    card: visible, saved: saved.has(cardId), centers, generatedAt: new Date(now).toISOString(),
    delays,
  };
}

export function loadMonitorWorkshops(viewer: Viewer): Promise<WorkshopsWorkspace> {
  return loadWorkshops(actorOf(viewer));
}

export async function loadMonitorWorkshop(viewer: Viewer, id: string): Promise<WorkshopDetail | null> {
  const detail = await loadWorkshop(actorOf(viewer), id);
  if (!detail || viewer.showMoney) return detail;
  return { ...detail, cards: money(viewer, detail.cards), performance: { ...detail.performance, totalCost: 0, averageCost: null } };
}

export type FollowupDashboardData = Readonly<{
  vehicles: DashboardVehicle[];
  cards: DashboardCard[];
  centers: DashboardCenter[];
  branches: BranchOption[];
  generatedAt: string;
}>;

/**
 * The Follow-up dashboard: every branch's vehicles, cards (without costs),
 * active maintenance centers, and branches. Read-only; card events are read
 * page by page with `loadActivityPage` (2026-12-17);
 * the caller authorizes `fleet:view`. Costs are never included, so the
 * client receives no financial data whatever the viewer's permissions.
 */
/**
 * Vehicles on a trip under way (`trips_active_idx`), each with the traveling account (its tracking page,
 * 2026-12-17), and vehicles with an open delay.
 */
async function activeVehicles(client: ReturnType<typeof createSupabaseAdminClient>, travelers: readonly TravelerRole[]): Promise<{ onTrip: Map<string, string | null>; delayed: Set<string> }> {
  // Only the viewer's travelers (2026-12-22): a vehicle a Driver is moving is not "on the road" for Follow-up,
  // and a road incident of a Driver's trip does not flag its vehicle there.
  const scope = travelers.length > 0 ? [...travelers] : ["-"];
  const [trips, delays] = await Promise.all([
    client.from("trips").select("vehicle_id, driver_id").in("traveler_role", scope).not("started_at", "is", null).is("ended_at", null).not("vehicle_id", "is", null).limit(5000),
    client.from("delays").select("vehicle_id,kind,trip:trips(traveler_role)").neq("status", "resolved").not("vehicle_id", "is", null).limit(5000),
  ]);
  if (trips.error) throw new MonitorStoreError("active-trips", trips.error.code);
  if (delays.error) throw new MonitorStoreError("open-delays", delays.error.code);
  const ids = (rows: { vehicle_id: string | null }[] | null) => new Set((rows ?? []).map((row) => row.vehicle_id).filter((id): id is string => typeof id === "string"));
  const onTrip = new Map<string, string | null>();
  for (const row of (trips.data ?? []) as { vehicle_id: string | null; driver_id: string | null }[]) {
    if (typeof row.vehicle_id === "string") onTrip.set(row.vehicle_id, onTrip.get(row.vehicle_id) ?? row.driver_id ?? null);
  }
  type DelayRow = { vehicle_id: string | null; kind: string; trip: { traveler_role: string | null } | null };
  const visibleDelays = ((delays.data ?? []) as unknown as DelayRow[]).filter((row) => row.kind !== "road" || scope.includes(row.trip?.traveler_role ?? ""));
  return { onTrip, delayed: ids(visibleDelays) };
}

export async function loadFollowupDashboard(viewer: Viewer, now: number = Date.now()): Promise<FollowupDashboardData> {
  const client = createSupabaseAdminClient();
  const [vehicles, cards, branches, centers, active] = await Promise.all([
    readAll((from, to) => client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").order("id").range(from, to)),
    // A summary: test/demo cards are left out (2026-12-13).
    listCards(client, actorOf(viewer), { limit: 5000, excludeTest: true }),
    listBranchOptions(client),
    listCenterOptions(client),
    // Flashing rows (2026-12-17) fail on their own (logged): the list still shows.
    activeVehicles(client, viewer.travelers).catch((error: unknown) => { reportMonitorError("active-vehicles", error); return { onTrip: new Map<string, string | null>(), delayed: new Set<string>() }; }),
  ]);
  if (vehicles.error) throw new MonitorStoreError("vehicles", vehicles.error.code);
  const records = await toRecords((vehicles.data ?? []) as unknown as VehicleDbRow[]);

  return {
    vehicles: records.map(({ id, plate, description, status, branchId, branchName, supervisorName, updatedAt }) => ({
      id, plate, description, status, branchId, branchName, supervisorName, updatedAt, onTrip: active.onTrip.has(id), tripDriverId: active.onTrip.get(id) ?? null, delayed: active.delayed.has(id),
    })),
    cards: cards.map((card) => ({
      id: card.id, number: card.number, vehicleId: card.vehicleId, branchId: card.branchId, stage: card.stage, holdReason: card.holdReason,
      priority: card.priority, faultType: card.faultType, faultTypeNames: card.faultTypeNames, centerName: card.centerName, dueAt: card.dueAt, workshopEntryAt: card.workshopEntryAt,
      followUpAfterHours: card.followUpAfterHours, openedAt: card.openedAt, stageChangedAt: card.stageChangedAt, updatedAt: card.updatedAt, closedAt: card.closedAt,
    })),
    centers: centers.map(({ id, name, branchId }) => ({ id, name, branchId })),
    branches,
    generatedAt: new Date(now).toISOString(),
  };
}

/** Every traveller role: a scope holding all of them hides nothing. */
const ALL_TRAVELERS = [...DRIVER_TRAVELER_ROLES, ...STAFF_TRAVELER_ROLES];

/**
 * Accounts whose "trip started" card events the scope may not see (2026-12-22): the authors of
 * such events whose current role is a traveller role the scope does not monitor (Follow-up: the
 * Drivers, owned by Applications). Empty when the scope monitors every traveller (Admin,
 * Developer). Read uncached: it decides what is shown.
 */
async function hiddenTripActors(client: ReturnType<typeof createSupabaseAdminClient>, travelers: readonly TravelerRole[]): Promise<string[]> {
  if (ALL_TRAVELERS.every((role) => travelers.includes(role))) return [];
  const { data, error } = await readAll((from, to) => client.from("maintenance_card_events").select("actor_id").eq("kind", "trip_started").not("actor_id", "is", null).order("id").range(from, to));
  if (error) throw new MonitorStoreError("trip-actors", error.code);
  const ids = [...new Set(((data ?? []) as { actor_id: string }[]).map((row) => row.actor_id))];
  if (ids.length === 0) return [];
  const accounts = await loadAccounts(client, { ids }).catch((failure: { code?: string }) => { throw new MonitorStoreError("trip-actors", failure.code); });
  return accounts.filter((account) => {
    const role = resolveRoleFromAppMetadata(account.app_metadata);
    return (ALL_TRAVELERS as readonly (string | null)[]).includes(role) && !monitorsTraveler(travelers, role);
  }).map((account) => account.id);
}

/** PostgREST filter: card events other than the hidden accounts' "trip started" ones (null when nothing is hidden). */
function visibleEventsFilter(hidden: readonly string[]): string | null {
  return hidden.length === 0 ? null : `kind.neq.trip_started,actor_id.not.in.(${hidden.join(",")})`;
}

/** Which card events a "Latest activity" card shows: one branch ("" = all) within the period. */
export type ActivityFilter = Readonly<{ branchId: string; period: DashboardPeriod }>;
/** The last event shown: the next page starts after it (newest first, then by id). */
export type ActivityCursor = Readonly<{ createdAt: string; id: number }>;
/** `total`: every event of the filter, counted with the first page only (null on later pages or when the count failed). */
export type ActivityPage = Readonly<{ items: DashboardEvent[]; hasMore: boolean; total: number | null }>;

const ACTIVITY_COLUMNS = "id,card_id,kind,from_stage,to_stage,actor_id,created_at,card:maintenance_cards!inner(card_number,branch_id,vehicle:vehicles(plate_number),branch:branches(name))";
type ActivityRow = {
  id: number; card_id: string; kind: string; from_stage: Stage | null; to_stage: Stage | null; actor_id: string | null; created_at: string;
  card: { card_number: number | string; branch_id: string; vehicle: { plate_number: string } | null; branch: { name: string } | null };
};

/**
 * One page of card events for the Admin and Follow-up "Latest activity" cards (2026-12-17): the
 * branch and period are filtered in the database and only `limit` rows (plus one, to know whether
 * more exist) are read, newest first; `after` continues from the last event shown (keyset, index
 * `maintenance_card_events_recent_idx`). Test/demo cards are left out, as in every summary.
 * The caller authorizes `fleet:view` or `reports:view`.
 */
export async function loadActivityPage(filter: ActivityFilter, travelers: readonly TravelerRole[], limit: number, after: ActivityCursor | null = null, now: number = Date.now()): Promise<ActivityPage> {
  const client = createSupabaseAdminClient();
  const since = new Date(now - filter.period * 86_400_000).toISOString();
  // A Driver's "trip started" entry is Applications' (2026-12-22): left out of Follow-up's feed and count.
  const visible = visibleEventsFilter(await hiddenTripActors(client, travelers));
  let query = client.from("maintenance_card_events").select(ACTIVITY_COLUMNS)
    .eq("card.is_test", false)
    .gte("created_at", since);
  if (filter.branchId) query = query.eq("card.branch_id", filter.branchId);
  if (visible) query = query.or(visible);
  if (after) query = query.or(`created_at.lt."${after.createdAt}",and(created_at.eq."${after.createdAt}",id.lt.${after.id})`);
  // "Showing 6 of 20" (2026-12-17): the first page also counts the filter's events (head only, no rows).
  let count = after ? null : client.from("maintenance_card_events").select("id,card:maintenance_cards!inner(branch_id)", { count: "exact", head: true })
    .eq("card.is_test", false)
    .gte("created_at", since);
  if (count && filter.branchId) count = count.eq("card.branch_id", filter.branchId);
  if (count && visible) count = count.or(visible);
  const [{ data, error }, counted] = await Promise.all([
    query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(limit + 1),
    count ?? Promise.resolve(null),
  ]);
  if (error) throw new MonitorStoreError("events", error.code);
  // A failed count only hides the total; the page still shows.
  if (counted?.error) reportMonitorError("events-count", new MonitorStoreError("events-count", counted.error.code));
  const total = counted && !counted.error ? counted.count ?? null : null;
  const rows = ((data ?? []) as unknown as ActivityRow[]).slice(0, limit);
  const names = await displayNames(client, [...new Set(rows.map((row) => row.actor_id).filter((id): id is string => id !== null))]);
  return {
    items: rows.map((row) => ({
      id: row.id, cardId: row.card_id, cardNumber: Number(row.card.card_number), plate: row.card.vehicle?.plate_number ?? "—",
      branchId: row.card.branch_id, branchName: row.card.branch?.name ?? "—",
      kind: row.kind, fromStage: row.from_stage, toStage: row.to_stage,
      actor: row.actor_id ? names.get(row.actor_id)?.name ?? "—" : "—", createdAt: row.created_at,
    })),
    hasMore: (data ?? []).length > limit,
    total,
  };
}

export type AdminDashboardFilter = ActivityFilter;

export type AdminDashboardData = Readonly<{
  /** The applied filter: an unknown branch falls back to all branches. */
  filter: AdminDashboardFilter;
  /** Active branches, for the branch filter. */
  branches: BranchOption[];
  summary: AdminDashboardSummary;
  /** Null when the viewer lacks `reports:financial`: no money is loaded at all. */
  financial: AdminFinancialSummary | null;
  /** The first page of card events of the filter's branch and period, newest first; null when they could not be read. */
  events: ActivityPage | null;
  /** The first page of open delays of the filter's branch escalated to the Admin (level 3), longest at that level first; null when they could not be read. */
  escalations: DelayPage | null;
  /** Pending extension requests and decisions of the last week (the Admin can reverse the latest); null when they could not be read. */
  extensions: ExtensionRequest[] | null;
  /** Who reads the dashboard, for the extension decisions (the server checks each decision again). */
  decisions: Readonly<{ viewerId: string; canDecide: boolean; canOverride: boolean }>;
  generatedAt: string;
}>;

/** Decided extension requests shown on the Admin dashboard: the last week. */
const DECIDED_EXTENSION_DAYS = 7;

/** Follow-up's "Support requests" queue: open delays from level 2 (maintenance and road) and pending extension requests. */
export type DelayQueue = Readonly<{ delays: Delay[]; extensions: ExtensionRequest[] }>;

/**
 * Follow-up's own queue (2026-12-13, replaces the 48-hour late-card rule):
 * delays that reached Follow-up (level 2 and above), highest level and longest
 * at it first, and extension requests awaiting a decision, oldest first.
 * The caller authorizes `fleet:view`.
 */
export async function loadFollowupQueue(viewer: Viewer): Promise<DelayQueue> {
  // Only the delays this reader hears about (2026-12-22): no road incident of a Driver's trip for Follow-up.
  const [delays, extensions] = await Promise.all([listOpenDelays({ minLevel: 2, hearing: { id: viewer.id, role: viewer.role } }), listPendingExtensions()]);
  return { delays, extensions };
}

/** "Request update" (Follow-up). The caller authorizes `maintenance:request-update`. */
export async function requestCardUpdate(actorId: string, cardId: string, note: string | null): Promise<"ok" | "not_found" | "closed" | "already_requested" | "invalid"> {
  const { error } = await createSupabaseAdminClient().rpc("maintenance_card_request_update", { p_card: cardId, p_actor: actorId, p_note: note });
  if (!error) return "ok";
  const known = /suc:(not_found|closed|already_requested|invalid)/.exec(error.message ?? "")?.[1];
  if (known) return known as "not_found" | "closed" | "already_requested" | "invalid";
  throw new MonitorStoreError("request update", error.code);
}
/**
 * The Vault ledger totals (`vault_summary()`, net of reversals) and the running
 * balance as it stood at `periodStart` (the last entry recorded before it;
 * entry numbers follow commit order). The caller authorized `vault:manage`.
 */
async function loadVaultFunds(periodStart: number): Promise<VaultFunds> {
  const client = createSupabaseAdminClient();
  const [summary, before] = await Promise.all([
    client.rpc("vault_summary"),
    client.from("vault_transactions").select("balance_after").lte("created_at", new Date(periodStart).toISOString()).order("number", { ascending: false }).limit(1),
  ]);
  if (summary.error) throw new MonitorStoreError("vault", summary.error.code);
  const row = ((summary.data ?? []) as Record<string, number | string | null>[])[0];
  if (!row) throw new MonitorStoreError("vault", "empty");
  const amount = (value: number | string | null | undefined) => Number(value ?? 0);
  // The start balance fails on its own: the arrow is left out, the balance still shows.
  if (before.error) reportMonitorError("vault-start", new MonitorStoreError("vault start", before.error.code));
  const startRow = ((before.data ?? []) as { balance_after: number | string }[])[0];
  return {
    balanceSar: amount(row.balance),
    depositsSar: amount(row.deposits),
    outflowsSar: amount(row.expenses) + amount(row.allocations),
    balanceAtStartSar: before.error ? null : amount(startRow?.balance_after ?? 0),
  };
}

/** Card payments (expenses and their reversals) recorded after `periodStart`. Caller authorized `reports:financial`. */
async function loadCardPaymentsSince(periodStart: number): Promise<CardPaymentEntry[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await readAll((from, to) => client.from("vault_transactions")
    .select("maintenance_card_id,amount_sar,kind")
    .not("maintenance_card_id", "is", null)
    .or("kind.eq.expense,reversed_kind.eq.expense")
    .gt("created_at", new Date(periodStart).toISOString())
    .order("id").range(from, to), { max: MONEY_ROW_LIMIT });
  if (error) throw new MonitorStoreError("card-payments", error.code);
  const rows = (data ?? []) as { maintenance_card_id: string; amount_sar: number | string; kind: string }[];
  if (rows.length >= MONEY_ROW_LIMIT) throw new MonitorStoreError("card-payments", "incomplete");
  return rows.map((row) => ({ cardId: row.maintenance_card_id, amountSar: Number(row.amount_sar), reversal: row.kind === "reversal" }));
}

/** Upper bound for the money queries (read in pages of 1000); a larger result fails rather than showing partial totals. */
const MONEY_ROW_LIMIT = 10000;

/**
 * The Admin dashboard: every branch's fleet, cards, workshops, and recent card
 * events, summarized on the server (only the figures reach the page).
 * Authorizes `reports:view` itself; money is selected only for
 * `reports:financial` holders. Returns null when the caller is not allowed.
 * `branch` and `period` come from the URL and are validated here.
 */
export async function loadAdminDashboard(request: Readonly<{ branch?: string; period?: string }> = {}, now: number = Date.now()): Promise<AdminDashboardData | null> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return null;
  const includeFinancial = hasPermission(auth.user.role, "reports:financial");
  const includeVault = includeFinancial && hasPermission(auth.user.role, "vault:manage");
  const period = parsePeriod(request.period);
  const periodStart = now - period * 86_400_000;
  const [data, money, vault, payments, operations] = await Promise.all([
    loadFollowupDashboard({ id: auth.user.id, showMoney: false, travelers: travelerRolesFor(auth.user.role), role: auth.user.role }, now),
    includeFinancial
      ? readAll((from, to) => createSupabaseAdminClient().from("maintenance_cards").select("id,branch_id,vehicle_id,estimated_cost_sar,paid_sar").eq("is_test", false).order("id").range(from, to), { max: MONEY_ROW_LIMIT })
      : Promise.resolve(null),
    // The Vault fails on its own: the card money still shows, the Vault figures show dashes.
    includeVault ? loadVaultFunds(periodStart).catch((error: unknown) => { reportMonitorError("vault", error); return null; }) : Promise.resolve(null),
    // So do the period's payments: only the "paid" arrow is left out.
    includeFinancial ? loadCardPaymentsSince(periodStart).catch((error: unknown) => { reportMonitorError("card-payments", error); return null; }) : Promise.resolve(null),
    // And the completion rates: only their chart is left out.
    loadOperationResults(completionWindows(now)).catch((error: unknown) => { reportMonitorError("operations", error); return null; }),
  ]);
  const branchId = request.branch && data.branches.some((branch) => branch.id === request.branch) ? request.branch : "";
  const filter: AdminDashboardFilter = { branchId, period };
  let financial: AdminFinancialSummary | null = null;
  if (money) {
    if (money.error) throw new MonitorStoreError("money", money.error.code);
    type MoneyRow = { id: string; branch_id: string; vehicle_id: string; estimated_cost_sar: number | string | null; paid_sar: number | string | null };
    const rows = (money.data ?? []) as MoneyRow[];
    if (rows.length >= MONEY_ROW_LIMIT) throw new MonitorStoreError("money", "incomplete");
    const inScope = rows.filter((row) => !branchId || row.branch_id === branchId);
    // Only the cards in scope (test cards are not loaded), as the "paid" figure itself.
    const paidInPeriod = payments ? netCardPayments(payments, new Set(inScope.map((row) => row.id))) : null;
    financial = adminFinancialSummary(inScope.map((row) => ({
      branchId: row.branch_id,
      vehicleId: row.vehicle_id,
      estimatedCostSar: row.estimated_cost_sar === null ? null : Number(row.estimated_cost_sar),
      paidSar: Number(row.paid_sar ?? 0),
    })), vault, paidInPeriod);
  }
  // Delays and extension requests fail on their own: the rest of the dashboard still shows.
  const since = new Date(now - DECIDED_EXTENSION_DAYS * 86_400_000).toISOString();
  const [events, escalations, delayed, pendingExtensions, decidedExtensions] = await Promise.all([
    loadActivityPage(filter, travelerRolesFor(auth.user.role), ACTIVITY_PAGE_SIZE, null, now).catch((error: unknown) => { reportMonitorError("events", error); return null; }),
    listEscalationsPage({ branchId, limit: ESCALATIONS_PAGE_SIZE, withTotal: true }).catch((error: unknown) => { reportMonitorError("escalations", error); return null; }),
    delayedVehicleIds().catch((error: unknown) => { reportMonitorError("delayed-vehicles", error); return undefined; }),
    listPendingExtensions().catch((error: unknown) => { reportMonitorError("extensions", error); return null; }),
    listDecidedExtensions({ since, limit: 50 }).catch((error: unknown) => { reportMonitorError("extensions", error); return null; }),
  ]);
  const extensions = pendingExtensions && decidedExtensions
    ? [...pendingExtensions, ...decidedExtensions.filter((request) => request.status !== "pending")].filter((request) => !branchId || request.branchId === branchId)
    : null;
  return {
    filter,
    branches: data.branches,
    escalations,
    extensions,
    decisions: {
      viewerId: auth.user.id,
      canDecide: hasPermission(auth.user.role, "maintenance:extension-decide"),
      canOverride: hasPermission(auth.user.role, "maintenance:extension-override"),
    },
    summary: adminDashboardSummary({
      vehicles: data.vehicles, cards: data.cards, centers: data.centers, branches: data.branches, now, operations,
      supervisorLateVehicleIds: delayed, branchId, period: filter.period,
    }),
    financial,
    events,
    generatedAt: data.generatedAt,
  };
}
