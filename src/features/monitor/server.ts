import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { listBranchOptions, listCards, listCenterOptions, loadCardDetail, type Actor, type BranchOption, type CardDetail, type CenterOption } from "@/features/maintenance/server";
import type { CardSummary, HoldReason, Stage } from "@/features/maintenance/model";
import { savedIds } from "@/features/saved/server";
import { displayNames } from "@/features/tracking/server";
import { loadWorkshop, loadWorkshops, type WorkshopDetail, type WorkshopsWorkspace } from "@/features/workshops/server";
import { buildVehicleRows, withoutMoney, type VehicleRecord, type VehicleRow, type VehicleStatus } from "./model";
import { DASHBOARD_PERIODS, parsePeriod, recentEvents, type DashboardCard, type DashboardPeriod, type DashboardCenter, type DashboardEvent, type DashboardVehicle } from "./dashboard";
import { cardEscalation, escalationInputOf, UPDATE_REQUEST_EVENT, type EscalationReason, type EscalationState } from "./escalation";
import { adminDashboardSummary, adminFinancialSummary, type AdminDashboardSummary, type AdminFinancialSummary } from "./admin-dashboard";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";

/**
 * Follow-up fleet monitoring: read-only views of every branch's vehicles,
 * maintenance cards, and workshops (user decision 2026-12-07). Callers
 * authorize `fleet:view`. Nothing here writes. Money is removed unless the
 * viewer holds `reports:financial` (`showMoney`).
 */

export type Viewer = Readonly<{ id: string; showMoney: boolean }>;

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
    client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").limit(5000),
    listCards(client, actorOf(viewer), { limit: 5000 }),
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
  generatedAt: string;
}>;

export async function loadVehicleDetail(viewer: Viewer, vehicleId: string, now: number = Date.now()): Promise<VehicleDetail | null> {
  const client = createSupabaseAdminClient();
  const vehicle = await client.from("vehicles").select(VEHICLE_COLUMNS).eq("id", vehicleId).maybeSingle();
  if (vehicle.error) throw new MonitorStoreError("vehicle", vehicle.error.code);
  if (!vehicle.data) return null;
  const [records, cardsResult, savedVehicles, savedCards] = await Promise.all([
    toRecords([vehicle.data as unknown as VehicleDbRow]),
    listCards(client, actorOf(viewer), { limit: 1000 }),
    savedIds(viewer.id, "vehicle"),
    savedIds(viewer.id, "maintenance_card"),
  ]);
  const cards = cardsResult.filter((card) => card.vehicleId === vehicleId);
  const cardIds = cards.map((card) => card.id);
  const [events, trips] = await Promise.all([
    cardIds.length
      ? client.from("maintenance_card_events").select("id,card_id,kind,from_stage,to_stage,hold_reason,actor_id,created_at").in("card_id", cardIds).order("created_at", { ascending: false }).limit(15)
      : Promise.resolve({ data: [], error: null }),
    client.from("trips").select("id,trip_number,driver_id,destination,started_at,ended_at")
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
    savedCards: cardIds.filter((id) => savedCards.has(id)),
    events: eventRows.map((row) => ({ id: row.id, cardId: row.card_id, cardNumber: numberOf.get(row.card_id) ?? 0, kind: row.kind, fromStage: row.from_stage, toStage: row.to_stage, holdReason: row.hold_reason, actor: name(row.actor_id), createdAt: row.created_at })),
    trips: tripRows.map((row) => ({ id: row.id, number: row.trip_number === null ? null : Number(row.trip_number), traveler: name(row.driver_id), destination: row.destination, startedAt: row.started_at, endedAt: row.ended_at })),
    generatedAt: new Date(now).toISOString(),
  };
}

export type MonitorCard = Readonly<{
  card: CardDetail;
  saved: boolean;
  branches: BranchOption[];
  centers: CenterOption[];
  generatedAt: string;
  /** Where the card stands in the late-card escalation (Follow-up "Request update"). */
  escalation: EscalationState;
}>;

export async function loadMonitorCard(viewer: Viewer, cardId: string): Promise<MonitorCard | null> {
  const client = createSupabaseAdminClient();
  const [card, saved, branches, centers] = await Promise.all([
    loadCardDetail(actorOf(viewer), cardId),
    savedIds(viewer.id, "maintenance_card"),
    listBranchOptions(client),
    listCenterOptions(client),
  ]);
  if (!card) return null;
  const visible: CardDetail = viewer.showMoney ? card : { ...withoutMoney(card), paid: 0 };
  const now = Date.now();
  return {
    card: visible, saved: saved.has(cardId), branches, centers, generatedAt: new Date(now).toISOString(),
    escalation: cardEscalation(escalationInputOf(card, card.events), now),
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
  events: DashboardEvent[];
  centers: DashboardCenter[];
  branches: BranchOption[];
  generatedAt: string;
}>;

/** Longest period the dashboard offers; older events are not loaded. */
const EVENT_WINDOW_MS = Math.max(...DASHBOARD_PERIODS) * 24 * 60 * 60_000;

/**
 * The Follow-up dashboard: every branch's vehicles, cards (without costs),
 * recent card events, active maintenance centers, and branches. Read-only;
 * the caller authorizes `fleet:view`. Costs are never included, so the
 * client receives no financial data whatever the viewer's permissions.
 */
export async function loadFollowupDashboard(viewer: Viewer, now: number = Date.now()): Promise<FollowupDashboardData> {
  const client = createSupabaseAdminClient();
  const [vehicles, cards, branches, centers, events] = await Promise.all([
    client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").limit(5000),
    listCards(client, actorOf(viewer), { limit: 5000 }),
    listBranchOptions(client),
    listCenterOptions(client),
    client.from("maintenance_card_events").select("id,card_id,kind,from_stage,to_stage,actor_id,created_at")
      .gte("created_at", new Date(now - EVENT_WINDOW_MS).toISOString()).order("created_at", { ascending: false }).limit(500),
  ]);
  if (vehicles.error) throw new MonitorStoreError("vehicles", vehicles.error.code);
  if (events.error) throw new MonitorStoreError("events", events.error.code);
  const records = await toRecords((vehicles.data ?? []) as unknown as VehicleDbRow[]);

  type EventRow = { id: number; card_id: string; kind: string; from_stage: Stage | null; to_stage: Stage | null; actor_id: string | null; created_at: string };
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const eventRows = ((events.data ?? []) as EventRow[]).filter((row) => cardById.has(row.card_id));
  const names = await displayNames(client, [...new Set(eventRows.map((row) => row.actor_id).filter((id): id is string => id !== null))]);

  return {
    vehicles: records.map(({ id, plate, description, status, branchId, branchName, supervisorName, updatedAt }) => ({ id, plate, description, status, branchId, branchName, supervisorName, updatedAt })),
    cards: cards.map((card) => ({
      id: card.id, number: card.number, vehicleId: card.vehicleId, branchId: card.branchId, stage: card.stage, holdReason: card.holdReason,
      priority: card.priority, faultType: card.faultType, centerName: card.centerName, dueAt: card.dueAt, workshopEntryAt: card.workshopEntryAt,
      followUpAfterHours: card.followUpAfterHours, openedAt: card.openedAt, stageChangedAt: card.stageChangedAt, updatedAt: card.updatedAt, closedAt: card.closedAt,
    })),
    events: eventRows.map((row) => {
      const card = cardById.get(row.card_id)!;
      return {
        id: row.id, cardId: row.card_id, cardNumber: card.number, plate: card.plate, branchId: card.branchId, branchName: card.branchName,
        kind: row.kind, fromStage: row.from_stage, toStage: row.to_stage,
        actor: row.actor_id ? names.get(row.actor_id)?.name ?? "—" : "—", createdAt: row.created_at,
      };
    }),
    centers: centers.map(({ id, name, branchId }) => ({ id, name, branchId })),
    branches,
    generatedAt: new Date(now).toISOString(),
  };
}

export type AdminDashboardFilter = Readonly<{ branchId: string; period: DashboardPeriod }>;

export type AdminDashboardData = Readonly<{
  /** The applied filter: an unknown branch falls back to all branches. */
  filter: AdminDashboardFilter;
  /** Active branches, for the branch filter. */
  branches: BranchOption[];
  summary: AdminDashboardSummary;
  /** Null when the viewer lacks `reports:financial`: no money is loaded at all. */
  financial: AdminFinancialSummary | null;
  /** Card events of the filter's branch and period, newest first (at most ADMIN_ACTIVITY_LIMIT). */
  events: DashboardEvent[];
  /** Open cards of the filter's branch escalated to the Admin (late supervisor and Follow-up), longest-escalated first; null when they could not be read. */
  escalations: EscalatedCard[] | null;
  generatedAt: string;
}>;

const ADMIN_ACTIVITY_LIMIT = 8;
/** Upper bound for the events of open cards read to evaluate escalations. */
const ESCALATION_EVENT_LIMIT = 10000;

export type EscalatedCard = Readonly<{
  cardId: string;
  cardNumber: number;
  plate: string;
  vehicleId: string;
  branchId: string;
  branchName: string;
  supervisorName: string | null;
  reason: EscalationReason;
  /** When the card was escalated, when the supervisor became late, and the Follow-up request (if any). */
  since: string;
  lateSince: string | null;
  requestedAt: string | null;
  requestedBy: string | null;
}>;

/** An open card on which the supervisor is late, with where it stands in the escalation. */
type LateCard = Readonly<{
  card: DashboardCard;
  vehicle: DashboardVehicle | undefined;
  state: Exclude<EscalationState, { status: "on_track" }>;
  /** Who made the card's pending "Request update", if anyone. */
  requestedBy: string | null;
}>;

/**
 * Open cards on which the supervisor is late (every escalation state but "on
 * track"). Reads every event of the open cards, so activity older than the
 * dashboard's activity window still counts.
 */
async function loadLateCards(data: FollowupDashboardData, now: number): Promise<LateCard[]> {
  const open = data.cards.filter((card) => card.stage !== "closed");
  if (open.length === 0) return [];
  const client = createSupabaseAdminClient();
  type Row = { card_id: string; kind: string; actor_id: string | null; created_at: string };
  const rows: Row[] = [];
  const ids = open.map((card) => card.id);
  // Chunked so the id list stays well inside URL limits.
  for (let index = 0; index < ids.length; index += 200) {
    const { data: page, error, count } = await client.from("maintenance_card_events")
      .select("card_id,kind,actor_id,created_at", { count: "exact" })
      .in("card_id", ids.slice(index, index + 200))
      .limit(ESCALATION_EVENT_LIMIT);
    if (error) throw new MonitorStoreError("escalation events", error.code);
    const list = (page ?? []) as Row[];
    if ((count ?? 0) > list.length) throw new MonitorStoreError("escalation events", "incomplete");
    rows.push(...list);
  }
  const byCard = new Map<string, Row[]>();
  for (const row of rows) byCard.set(row.card_id, [...(byCard.get(row.card_id) ?? []), row]);
  const vehicleById = new Map(data.vehicles.map((vehicle) => [vehicle.id, vehicle]));

  const late = open.flatMap((card) => {
    const events = byCard.get(card.id) ?? [];
    const state = cardEscalation(escalationInputOf(card, events.map((event) => ({ kind: event.kind, createdAt: event.created_at }))), now);
    if (state.status === "on_track") return [];
    const requestedAt = state.status === "awaiting_followup" ? null : state.requestedAt;
    const request = requestedAt === null ? undefined : events.find((event) => event.kind === UPDATE_REQUEST_EVENT && Date.parse(event.created_at) === Date.parse(requestedAt));
    return [{ card, state, requesterId: request?.actor_id ?? null }];
  });
  const names = await displayNames(client, [...new Set(late.map((item) => item.requesterId).filter((id): id is string => id !== null))]);
  return late.map(({ card, state, requesterId }) => ({
    card, state, vehicle: vehicleById.get(card.vehicleId),
    requestedBy: requesterId ? names.get(requesterId)?.name ?? null : null,
  }));
}

/** Open cards escalated to the Admin, longest-escalated first, and the vehicles whose supervisor is (or was) late. */
async function loadEscalations(data: FollowupDashboardData, now: number): Promise<{ escalated: EscalatedCard[]; supervisorLate: Set<string> }> {
  const late = await loadLateCards(data, now);
  const escalated = late
    .flatMap(({ card, vehicle, state, requestedBy }): EscalatedCard[] => state.status !== "escalated" ? [] : [{
      cardId: card.id, cardNumber: card.number, plate: vehicle?.plate ?? "—", vehicleId: card.vehicleId,
      branchId: card.branchId, branchName: vehicle?.branchName ?? "—", supervisorName: vehicle?.supervisorName ?? null,
      reason: state.reason, since: state.since, lateSince: state.lateSince, requestedAt: state.requestedAt, requestedBy,
    }])
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  return { escalated, supervisorLate: new Set(late.map((item) => item.card.vehicleId)) };
}

/** A card in the Follow-up dashboard's "Support requests" queue. */
export type FollowupQueueItem = Readonly<{
  cardId: string;
  cardNumber: number;
  plate: string;
  branchId: string;
  branchName: string;
  supervisorName: string | null;
  lateSince: string | null;
  requestedAt: string | null;
  requestedBy: string | null;
}> & (
  /** The supervisor is late; Follow-up should "Request update" by `deadline`. */
  | Readonly<{ status: "awaiting_followup"; deadline: string }>
  /** Escalated to the Admin since `since`. */
  | Readonly<{ status: "escalated"; reason: EscalationReason; since: string }>
);

/**
 * Follow-up's own queue (user decision 2026-12-12): open cards on which the
 * supervisor is late and Follow-up still has to "Request update" (earliest
 * deadline first), then cards already escalated to the Admin (longest-escalated
 * first). Cards waiting on the supervisor's answer to a request are left out.
 * The caller authorizes `fleet:view`; `data` is the Follow-up dashboard data.
 */
export async function loadFollowupQueue(data: FollowupDashboardData, now: number = Date.now()): Promise<FollowupQueueItem[]> {
  const late = await loadLateCards(data, now);
  const items = late.flatMap(({ card, vehicle, state, requestedBy }): FollowupQueueItem[] => {
    const base = {
      cardId: card.id, cardNumber: card.number, plate: vehicle?.plate ?? "—", branchId: card.branchId,
      branchName: vehicle?.branchName ?? "—", supervisorName: vehicle?.supervisorName ?? null,
      lateSince: state.lateSince, requestedAt: state.status === "awaiting_followup" ? null : state.requestedAt, requestedBy,
    };
    if (state.status === "awaiting_followup") return [{ ...base, status: "awaiting_followup", deadline: state.deadline }];
    if (state.status === "escalated") return [{ ...base, status: "escalated", reason: state.reason, since: state.since }];
    return [];
  });
  const order = (item: FollowupQueueItem) => (item.status === "awaiting_followup" ? 0 : 1);
  const at = (item: FollowupQueueItem) => Date.parse(item.status === "awaiting_followup" ? item.deadline : item.since);
  return items.sort((a, b) => order(a) - order(b) || at(a) - at(b));
}

/** "Request update" (Follow-up). The caller authorizes `maintenance:request-update`. */
export async function requestCardUpdate(actorId: string, cardId: string, note: string | null): Promise<"ok" | "not_found" | "closed" | "already_requested" | "invalid"> {
  const { error } = await createSupabaseAdminClient().rpc("maintenance_card_request_update", { p_card: cardId, p_actor: actorId, p_note: note });
  if (!error) return "ok";
  const known = /suc:(not_found|closed|already_requested|invalid)/.exec(error.message ?? "")?.[1];
  if (known) return known as "not_found" | "closed" | "already_requested" | "invalid";
  throw new MonitorStoreError("request update", error.code);
}
/** Upper bound for the money query; a larger result fails rather than showing partial totals. */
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
  const [data, money] = await Promise.all([
    loadFollowupDashboard({ id: auth.user.id, showMoney: false }, now),
    includeFinancial
      ? createSupabaseAdminClient().from("maintenance_cards").select("branch_id,vehicle_id,estimated_cost_sar,paid_sar", { count: "exact" }).limit(MONEY_ROW_LIMIT)
      : Promise.resolve(null),
  ]);
  const branchId = request.branch && data.branches.some((branch) => branch.id === request.branch) ? request.branch : "";
  const filter: AdminDashboardFilter = { branchId, period: parsePeriod(request.period) };
  let financial: AdminFinancialSummary | null = null;
  if (money) {
    if (money.error) throw new MonitorStoreError("money", money.error.code);
    type MoneyRow = { branch_id: string; vehicle_id: string; estimated_cost_sar: number | string | null; paid_sar: number | string | null };
    const rows = (money.data ?? []) as MoneyRow[];
    if ((money.count ?? 0) > rows.length) throw new MonitorStoreError("money", "incomplete");
    financial = adminFinancialSummary(rows.filter((row) => !branchId || row.branch_id === branchId).map((row) => ({
      branchId: row.branch_id,
      vehicleId: row.vehicle_id,
      estimatedCostSar: row.estimated_cost_sar === null ? null : Number(row.estimated_cost_sar),
      paidSar: Number(row.paid_sar ?? 0),
    })));
  }
  // Escalations fail on their own: the rest of the dashboard still shows.
  const escalation = await loadEscalations(data, now).catch((error: unknown) => { reportMonitorError("escalations", error); return null; });
  return {
    filter,
    branches: data.branches,
    escalations: escalation ? escalation.escalated.filter((item) => !branchId || item.branchId === branchId) : null,
    summary: adminDashboardSummary({
      vehicles: data.vehicles, cards: data.cards, centers: data.centers, branches: data.branches, now,
      supervisorLateVehicleIds: escalation?.supervisorLate, branchId, period: filter.period,
    }),
    financial,
    events: recentEvents(data.events, filter, now).slice(0, ADMIN_ACTIVITY_LIMIT),
    generatedAt: data.generatedAt,
  };
}
