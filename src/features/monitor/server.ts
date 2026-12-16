import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { listBranchOptions, listCards, listCenterOptions, loadCardDetail, type Actor, type BranchOption, type CardDetail, type CenterOption } from "@/features/maintenance/server";
import type { CardSummary, HoldReason, Stage } from "@/features/maintenance/model";
import { savedIds } from "@/features/saved/server";
import { displayNames } from "@/features/tracking/server";
import { loadWorkshop, loadWorkshops, type WorkshopDetail, type WorkshopsWorkspace } from "@/features/workshops/server";
import { buildVehicleRows, withoutMoney, type VehicleRecord, type VehicleRow, type VehicleStatus } from "./model";
import { DASHBOARD_PERIODS, parsePeriod, recentEvents, type DashboardCard, type DashboardPeriod, type DashboardCenter, type DashboardEvent, type DashboardVehicle } from "./dashboard";
import { delayedVehicleIds, listDecidedExtensions, listOpenDelays, listPendingExtensions, loadCardDelays, reportDelayError, type CardDelays } from "@/features/delays/server";
import type { Delay, ExtensionRequest } from "@/features/delays/model";
import { adminDashboardSummary, adminFinancialSummary, netCardPayments, type AdminDashboardSummary, type AdminFinancialSummary, type CardPaymentEntry, type VaultFunds } from "./admin-dashboard";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { readAll } from "@/lib/supabase/read-all";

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
    readAll((from, to) => client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").order("id").range(from, to)),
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
  /** The card's delay monitoring (open delay, history, extension requests); null when it could not be read. */
  delays: CardDelays | null;
}>;

export async function loadMonitorCard(viewer: Viewer, cardId: string): Promise<MonitorCard | null> {
  const client = createSupabaseAdminClient();
  const [card, saved, branches, centers, delays] = await Promise.all([
    loadCardDetail(actorOf(viewer), cardId),
    savedIds(viewer.id, "maintenance_card"),
    listBranchOptions(client),
    listCenterOptions(client),
    loadCardDelays(cardId).catch((error: unknown) => { reportDelayError("card", error); return null; }),
  ]);
  if (!card) return null;
  const visible: CardDetail = viewer.showMoney ? card : { ...withoutMoney(card), paid: 0 };
  const now = Date.now();
  return {
    card: visible, saved: saved.has(cardId), branches, centers, generatedAt: new Date(now).toISOString(),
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
    readAll((from, to) => client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").order("id").range(from, to)),
    // A summary: test/demo cards are left out (2026-12-13).
    listCards(client, actorOf(viewer), { limit: 5000, excludeTest: true }),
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
      priority: card.priority, faultType: card.faultType, faultTypeNames: card.faultTypeNames, centerName: card.centerName, dueAt: card.dueAt, workshopEntryAt: card.workshopEntryAt,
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
  /** Open delays of the filter's branch escalated to the Admin (level 3), longest at that level first; null when they could not be read. */
  escalations: Delay[] | null;
  /** Pending extension requests and decisions of the last week (the Admin can reverse the latest); null when they could not be read. */
  extensions: ExtensionRequest[] | null;
  /** Who reads the dashboard, for the extension decisions (the server checks each decision again). */
  decisions: Readonly<{ viewerId: string; canDecide: boolean; canOverride: boolean }>;
  generatedAt: string;
}>;

/** Latest activity events sent to the Admin dashboard; the card shows 8 and "Load more" adds 8 at a time (2026-12-16). */
const ADMIN_ACTIVITY_LIMIT = 64;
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
export async function loadFollowupQueue(): Promise<DelayQueue> {
  const [delays, extensions] = await Promise.all([listOpenDelays({ minLevel: 2 }), listPendingExtensions()]);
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
  const { data, error, count } = await createSupabaseAdminClient().from("vault_transactions")
    .select("maintenance_card_id,amount_sar,kind", { count: "exact" })
    .not("maintenance_card_id", "is", null)
    .or("kind.eq.expense,reversed_kind.eq.expense")
    .gt("created_at", new Date(periodStart).toISOString())
    .limit(MONEY_ROW_LIMIT);
  if (error) throw new MonitorStoreError("card-payments", error.code);
  const rows = (data ?? []) as { maintenance_card_id: string; amount_sar: number | string; kind: string }[];
  if ((count ?? 0) > rows.length) throw new MonitorStoreError("card-payments", "incomplete");
  return rows.map((row) => ({ cardId: row.maintenance_card_id, amountSar: Number(row.amount_sar), reversal: row.kind === "reversal" }));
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
  const includeVault = includeFinancial && hasPermission(auth.user.role, "vault:manage");
  const period = parsePeriod(request.period);
  const periodStart = now - period * 86_400_000;
  const [data, money, vault, payments] = await Promise.all([
    loadFollowupDashboard({ id: auth.user.id, showMoney: false }, now),
    includeFinancial
      ? createSupabaseAdminClient().from("maintenance_cards").select("id,branch_id,vehicle_id,estimated_cost_sar,paid_sar", { count: "exact" }).eq("is_test", false).limit(MONEY_ROW_LIMIT)
      : Promise.resolve(null),
    // The Vault fails on its own: the card money still shows, the Vault figures show dashes.
    includeVault ? loadVaultFunds(periodStart).catch((error: unknown) => { reportMonitorError("vault", error); return null; }) : Promise.resolve(null),
    // So do the period's payments: only the "paid" arrow is left out.
    includeFinancial ? loadCardPaymentsSince(periodStart).catch((error: unknown) => { reportMonitorError("card-payments", error); return null; }) : Promise.resolve(null),
  ]);
  const branchId = request.branch && data.branches.some((branch) => branch.id === request.branch) ? request.branch : "";
  const filter: AdminDashboardFilter = { branchId, period };
  let financial: AdminFinancialSummary | null = null;
  if (money) {
    if (money.error) throw new MonitorStoreError("money", money.error.code);
    type MoneyRow = { id: string; branch_id: string; vehicle_id: string; estimated_cost_sar: number | string | null; paid_sar: number | string | null };
    const rows = (money.data ?? []) as MoneyRow[];
    if ((money.count ?? 0) > rows.length) throw new MonitorStoreError("money", "incomplete");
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
  const [escalations, delayed, pendingExtensions, decidedExtensions] = await Promise.all([
    listOpenDelays({ minLevel: 3 }).catch((error: unknown) => { reportMonitorError("escalations", error); return null; }),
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
    escalations: escalations ? escalations.filter((item) => !branchId || item.branchId === branchId) : null,
    extensions,
    decisions: {
      viewerId: auth.user.id,
      canDecide: hasPermission(auth.user.role, "maintenance:extension-decide"),
      canOverride: hasPermission(auth.user.role, "maintenance:extension-override"),
    },
    summary: adminDashboardSummary({
      vehicles: data.vehicles, cards: data.cards, centers: data.centers, branches: data.branches, now,
      supervisorLateVehicleIds: delayed, branchId, period: filter.period,
    }),
    financial,
    events: recentEvents(data.events, filter, now).slice(0, ADMIN_ACTIVITY_LIMIT),
    generatedAt: data.generatedAt,
  };
}
