import { AT_WORKSHOP_STAGES, isPastDue, nextFollowUpAt, type FaultType, type FaultTypeNames, type HoldReason, type Priority, type Stage } from "../maintenance/model";
import type { VehicleStatus } from "./model";

/**
 * Follow-up dashboard (pure, no I/O). Every figure is derived from stored
 * vehicles, maintenance cards, and card events; nothing is estimated. The
 * types carry no money: the dashboard never receives costs, whatever the
 * viewer's permissions.
 */

export const DASHBOARD_PERIODS = [7, 30, 90] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];
export const DEFAULT_PERIOD: DashboardPeriod = 30;
const DAY_MS = 24 * 60 * 60_000;

export function parsePeriod(value: unknown): DashboardPeriod {
  const parsed = Number(value);
  return (DASHBOARD_PERIODS as readonly number[]).includes(parsed) ? (parsed as DashboardPeriod) : DEFAULT_PERIOD;
}

export type DashboardVehicle = Readonly<{
  id: string;
  plate: string;
  description: string | null;
  status: VehicleStatus;
  branchId: string;
  branchName: string;
  supervisorName: string | null;
  updatedAt: string;
}>;

/** A maintenance card without costs. */
export type DashboardCard = Readonly<{
  id: string;
  number: number;
  vehicleId: string;
  branchId: string;
  stage: Stage;
  holdReason: HoldReason | null;
  priority: Priority;
  faultType: FaultType;
  faultTypeNames: FaultTypeNames | null;
  centerName: string | null;
  dueAt: string | null;
  workshopEntryAt: string | null;
  followUpAfterHours: number | null;
  openedAt: string;
  stageChangedAt: string;
  updatedAt: string;
  closedAt: string | null;
}>;

export type DashboardEvent = Readonly<{
  id: number;
  cardId: string;
  cardNumber: number;
  plate: string;
  branchId: string;
  branchName: string;
  kind: string;
  fromStage: Stage | null;
  toStage: Stage | null;
  actor: string;
  createdAt: string;
}>;

export type DashboardCenter = Readonly<{ id: string; name: string; branchId: string | null }>;

export type DashboardFilters = Readonly<{ branchId: string; period: DashboardPeriod; query: string }>;

export type DashboardMetrics = Readonly<{
  vehicles: number;
  branches: number;
  atWorkshop: number;
  openCards: number;
  openedInPeriod: number;
  pastDue: number;
  followUpDue: number;
  onHold: number;
  waitingParts: number;
  needsAction: number;
  urgent: number;
  high: number;
  closedInPeriod: number;
  /** Mean hours from opening to closing for cards closed in the period; null when none closed. */
  averageRepairHours: number | null;
  activeCenters: number;
}>;

export type FollowUpRow = Readonly<{
  vehicleId: string;
  plate: string;
  description: string | null;
  branchName: string;
  supervisorName: string | null;
  cardId: string | null;
  centerName: string | null;
  faultType: FaultType | null;
  faultTypeNames: FaultTypeNames | null;
  stage: Stage | null;
  /** The vehicle is flagged "needs follow-up" by its supervisor. */
  flagged: boolean;
  late: boolean;
  cardCount: number;
  workshopEntryAt: string | null;
  dueAt: string | null;
  lastActivityAt: string;
}>;

const inBranch = (branchId: string) => (item: { branchId: string | null }) => !branchId || item.branchId === branchId;

/** Vehicles that need Follow-up attention: an open card or the "needs follow-up" flag. Flagged, then late, then most recent. */
export function followUpRows(vehicles: readonly DashboardVehicle[], cards: readonly DashboardCard[], now: number): FollowUpRow[] {
  const byVehicle = new Map<string, DashboardCard[]>();
  for (const card of cards) byVehicle.set(card.vehicleId, [...(byVehicle.get(card.vehicleId) ?? []), card]);
  const rows: FollowUpRow[] = [];
  for (const vehicle of vehicles) {
    const own = byVehicle.get(vehicle.id) ?? [];
    const open = own.find((card) => card.stage !== "closed") ?? null;
    const flagged = vehicle.status === "needs_follow_up";
    if (!open && !flagged) continue;
    const latest = own.reduce((max, card) => Math.max(max, Date.parse(card.updatedAt)), Date.parse(vehicle.updatedAt));
    rows.push({
      vehicleId: vehicle.id,
      plate: vehicle.plate,
      description: vehicle.description,
      branchName: vehicle.branchName,
      supervisorName: vehicle.supervisorName,
      cardId: open?.id ?? null,
      centerName: open?.centerName ?? null,
      faultType: open?.faultType ?? null,
      faultTypeNames: open?.faultTypeNames ?? null,
      stage: open?.stage ?? null,
      flagged,
      late: open ? isPastDue(open, now) : false,
      cardCount: own.length,
      workshopEntryAt: open?.workshopEntryAt ?? null,
      dueAt: open?.dueAt ?? null,
      lastActivityAt: new Date(latest).toISOString(),
    });
  }
  return rows.sort((a, b) => Number(b.flagged) - Number(a.flagged) || Number(b.late) - Number(a.late)
    || Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) || a.plate.localeCompare(b.plate));
}

export function searchRows(rows: readonly FollowUpRow[], query: string): FollowUpRow[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...rows];
  return rows.filter((row) => [row.plate, row.description, row.branchName, row.supervisorName, row.centerName]
    .some((value) => value?.toLocaleLowerCase().includes(needle)));
}

/** First vehicle, then maintenance center, whose plate/description/supervisor or name matches. */
export function findSearchTarget(vehicles: readonly DashboardVehicle[], centers: readonly DashboardCenter[], query: string): { kind: "vehicle" | "center"; id: string } | null {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return null;
  const exact = vehicles.find((vehicle) => vehicle.plate.toLocaleLowerCase() === needle);
  const vehicle = exact ?? vehicles.find((item) => [item.plate, item.description, item.supervisorName]
    .some((value) => value?.toLocaleLowerCase().includes(needle)));
  if (vehicle) return { kind: "vehicle", id: vehicle.id };
  const center = centers.find((item) => item.name.toLocaleLowerCase().includes(needle));
  return center ? { kind: "center", id: center.id } : null;
}

export function dashboardMetrics(vehicles: readonly DashboardVehicle[], cards: readonly DashboardCard[], centers: readonly DashboardCenter[], filters: Pick<DashboardFilters, "branchId" | "period">, now: number): DashboardMetrics {
  const ownVehicles = vehicles.filter(inBranch(filters.branchId));
  const ownCards = cards.filter(inBranch(filters.branchId));
  const open = ownCards.filter((card) => card.stage !== "closed");
  const since = now - filters.period * DAY_MS;
  const closed = ownCards.filter((card) => card.closedAt !== null && Date.parse(card.closedAt) >= since && Date.parse(card.closedAt) <= now);
  const durations = closed.map((card) => (Date.parse(card.closedAt!) - Date.parse(card.openedAt)) / 3_600_000).filter((hours) => Number.isFinite(hours) && hours >= 0);
  const lateVehicles = new Set(open.filter((card) => isPastDue(card, now)).map((card) => card.vehicleId));
  return {
    vehicles: ownVehicles.length,
    branches: new Set(ownVehicles.map((vehicle) => vehicle.branchId)).size,
    atWorkshop: new Set(open.filter((card) => AT_WORKSHOP_STAGES.includes(card.stage)).map((card) => card.vehicleId)).size,
    openCards: open.length,
    openedInPeriod: ownCards.filter((card) => Date.parse(card.openedAt) >= since).length,
    pastDue: open.filter((card) => isPastDue(card, now)).length,
    followUpDue: open.filter((card) => { const at = nextFollowUpAt(card); return at !== null && Date.parse(at) <= now; }).length,
    onHold: open.filter((card) => card.stage === "on_hold").length,
    waitingParts: open.filter((card) => card.stage === "on_hold" && card.holdReason === "parts").length,
    needsAction: ownVehicles.filter((vehicle) => vehicle.status === "needs_follow_up" || lateVehicles.has(vehicle.id)).length,
    urgent: open.filter((card) => card.priority === "urgent").length,
    high: open.filter((card) => card.priority === "high").length,
    closedInPeriod: closed.length,
    averageRepairHours: durations.length ? durations.reduce((sum, hours) => sum + hours, 0) / durations.length : null,
    activeCenters: centers.filter((center) => !filters.branchId || center.branchId === null || center.branchId === filters.branchId).length,
  };
}

/** Card events in the branch and period, newest first. */
export function recentEvents(events: readonly DashboardEvent[], filters: Pick<DashboardFilters, "branchId" | "period">, now: number): DashboardEvent[] {
  const since = now - filters.period * DAY_MS;
  return events
    .filter((event) => inBranch(filters.branchId)(event) && Date.parse(event.createdAt) >= since)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id);
}
