import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { listBranchOptions, listCards, listCenterOptions, loadCardDetail, type Actor, type BranchOption, type CardDetail, type CenterOption } from "@/features/maintenance/server";
import type { CardSummary, HoldReason, Stage } from "@/features/maintenance/model";
import { savedIds } from "@/features/saved/server";
import { displayNames } from "@/features/tracking/server";
import { loadWorkshop, loadWorkshops, type WorkshopDetail, type WorkshopsWorkspace } from "@/features/workshops/server";
import { buildVehicleRows, withoutMoney, type VehicleRecord, type VehicleRow, type VehicleStatus } from "./model";
import { DASHBOARD_PERIODS, type DashboardCard, type DashboardCenter, type DashboardEvent, type DashboardVehicle } from "./dashboard";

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

export type MonitorCard = Readonly<{ card: CardDetail; saved: boolean; branches: BranchOption[]; centers: CenterOption[]; generatedAt: string }>;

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
  return { card: visible, saved: saved.has(cardId), branches, centers, generatedAt: new Date().toISOString() };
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
