import { AS_TYPED, inBothLanguages, type ContentText } from "../translation/model";
import { AT_WORKSHOP_STAGES, isPastDue, type CardSummary, type FaultType, type FaultTypeNames, type Stage } from "../maintenance/model";

/**
 * Follow-up fleet monitoring (read-only, every branch). Vehicle rows combine
 * the stored vehicle with its open maintenance card, matching the Follow-up
 * prototype's fleet register (prime-branch-design/new dash, #vehicles).
 */

export const VEHICLE_STATUSES = ["operational", "in_maintenance", "needs_follow_up"] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export type VehicleRecord = Readonly<{
  id: string;
  plate: string;
  description: string | null;
  status: VehicleStatus;
  branchId: string;
  branchName: string;
  supervisorId: string | null;
  supervisorName: string | null;
  updatedAt: string;
}>;

export type VehicleRow = VehicleRecord & Readonly<{
  /** The vehicle's open card (at most one per vehicle). */
  openCardId: string | null;
  openCardNumber: number | null;
  stage: Stage | null;
  faultType: FaultType | null;
  faultTypeNames: FaultTypeNames | null;
  centerName: string | null;
  workshopEntryAt: string | null;
  dueAt: string | null;
  /** The open card is past its due date. */
  late: boolean;
  cardCount: number;
  /** Latest change of the vehicle or any of its cards. */
  lastActivityAt: string;
  saved: boolean;
}>;

export function buildVehicleRows(vehicles: readonly VehicleRecord[], cards: readonly CardSummary[], saved: ReadonlySet<string>, now: number): VehicleRow[] {
  const byVehicle = new Map<string, CardSummary[]>();
  for (const card of cards) byVehicle.set(card.vehicleId, [...(byVehicle.get(card.vehicleId) ?? []), card]);
  return vehicles.map((vehicle) => {
    const own = byVehicle.get(vehicle.id) ?? [];
    const open = own.find((card) => card.stage !== "closed") ?? null;
    const latest = own.reduce((max, card) => Math.max(max, Date.parse(card.updatedAt)), Date.parse(vehicle.updatedAt));
    return {
      ...vehicle,
      openCardId: open?.id ?? null,
      openCardNumber: open?.number ?? null,
      stage: open?.stage ?? null,
      faultType: open?.faultType ?? null,
      faultTypeNames: open?.faultTypeNames ?? null,
      centerName: open?.centerName ?? null,
      workshopEntryAt: open?.workshopEntryAt ?? null,
      dueAt: open?.dueAt ?? null,
      late: open ? isPastDue(open, now) : false,
      cardCount: own.length,
      lastActivityAt: new Date(latest).toISOString(),
      saved: saved.has(vehicle.id),
    };
  }).sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) || a.plate.localeCompare(b.plate));
}

export type VehicleStats = Readonly<{ total: number; atWorkshop: number; openCards: number; needsAction: number }>;

/** Header figures: all vehicles, vehicles at a workshop, open cards, and vehicles needing action (late card or flagged for follow-up). */
export function vehicleStats(rows: readonly VehicleRow[]): VehicleStats {
  return {
    total: rows.length,
    atWorkshop: rows.filter((row) => row.stage !== null && AT_WORKSHOP_STAGES.includes(row.stage)).length,
    openCards: rows.filter((row) => row.openCardId !== null).length,
    needsAction: rows.filter((row) => row.late || row.status === "needs_follow_up").length,
  };
}

export type VehicleFilters = Readonly<{ query: string; branchId: string; supervisorId: string; status: "" | VehicleStatus | "late"; faultType: "" | FaultType }>;

export const EMPTY_VEHICLE_FILTERS: VehicleFilters = { query: "", branchId: "", supervisorId: "", status: "", faultType: "" };

export function filterVehicles(rows: readonly VehicleRow[], filters: VehicleFilters, tx: ContentText = AS_TYPED): VehicleRow[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (filters.branchId && row.branchId !== filters.branchId) return false;
    if (filters.supervisorId && row.supervisorId !== filters.supervisorId) return false;
    if (filters.status === "late" ? !row.late : filters.status && row.status !== filters.status) return false;
    if (filters.faultType && row.faultType !== filters.faultType) return false;
    if (!query) return true;
    return [row.plate, inBothLanguages(row.description, tx), inBothLanguages(row.branchName, tx), row.supervisorName, inBothLanguages(row.centerName, tx)]
      .some((value) => value?.toLocaleLowerCase().includes(query));
  });
}

/** Removes money from cards for viewers without `reports:financial`. */
export function withoutMoney<T extends Pick<CardSummary, "estimatedCost" | "actualCost">>(card: T): T {
  return { ...card, estimatedCost: null, actualCost: null };
}
