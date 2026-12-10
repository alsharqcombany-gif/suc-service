import { AT_WORKSHOP_STAGES, isPastDue } from "../maintenance/model";
import { sumFinancials, type ReportFinancials } from "../reports/model";
import { dashboardMetrics, type DashboardCard, type DashboardCenter, type DashboardVehicle } from "./dashboard";

/**
 * Admin dashboard (pure, no I/O): the summary cards and charts, derived only
 * from stored vehicles, maintenance cards, active maintenance centers, and
 * branches. Shares its definitions with the Follow-up dashboard
 * (`dashboardMetrics`), the workshop page (turnaround), and Reports (money).
 *
 * Definitions:
 * - "Waiting for the workshop": open cards in the `to_workshop` stage.
 * - "Workshop turnaround": mean hours from workshop entry (or opening when
 *   no entry was recorded) to closing, for cards closed in the last 30 days.
 *   There is no stored service agreement, so "within agreement" has no value.
 * - "Completion by branch": of the cards a branch handled in the period
 *   (open at some point in it), the share closed in it. No cards → no rate.
 * - "Needs follow-up" (one definition for the fleet pie and the cards): the
 *   vehicle is flagged by its supervisor, has an overdue open card, or its
 *   supervisor is late under the escalation rule (./escalation.ts). The pie
 *   splits the fleet without overlap: needs follow-up, else in maintenance
 *   (an open card or stored status), else operational.
 * - Money: every recorded card (estimate, paid to date, outstanding on cards
 *   with an estimate), as in Reports. Only for viewers with `reports:financial`.
 */

const DAY_MS = 24 * 60 * 60_000;
const TURNAROUND_DAYS = 30;

export const COMPLETION_PERIODS = ["week", "month", "year"] as const;
export type CompletionPeriod = (typeof COMPLETION_PERIODS)[number];
const PERIOD_DAYS: Readonly<Record<CompletionPeriod, number>> = { week: 7, month: 30, year: 365 };

export type BranchCompletion = Readonly<{ branchId: string; name: string; handled: number; completed: number; rate: number | null }>;

export type MoneyCard = Readonly<{ branchId: string; vehicleId: string; estimatedCostSar: number | null; paidSar: number }>;

export type AdminFinancialSummary = ReportFinancials & Readonly<{
  /** Branches and vehicles with at least one cost recorded (estimate or payment). */
  branches: number;
  vehicles: number;
  /** Paid and outstanding as a whole percentage of the estimate; null without an estimate. */
  paidPercent: number | null;
  outstandingPercent: number | null;
}>;

export type AdminDashboardSummary = Readonly<{
  vehicles: Readonly<{ total: number; branches: number; atWorkshop: number }>;
  cards: Readonly<{ open: number; total: number; pastDue: number }>;
  waitingWorkshop: Readonly<{ count: number; pastDue: number; onHold: number }>;
  needsAction: Readonly<{ count: number; urgent: number; high: number }>;
  turnaround: Readonly<{ hours: number | null; centers: number }>;
  branches: Readonly<{ active: number; covered: number }>;
  atWorkshop: Readonly<{ count: number; fleetPercent: number | null }>;
  /** Vehicles with an overdue open card, and vehicles needing follow-up (see the definition above). */
  lateVehicles: Readonly<{ count: number; needsFollowUp: number }>;
  fleetStatus: Readonly<{ operational: number; inMaintenance: number; needsFollowUp: number }>;
  completion: Readonly<Record<CompletionPeriod, BranchCompletion[]>>;
}>;

export type AdminDashboardInput = Readonly<{
  vehicles: readonly DashboardVehicle[];
  cards: readonly DashboardCard[];
  centers: readonly DashboardCenter[];
  /** Active branches, already in display order. */
  branches: readonly Readonly<{ id: string; name: string }>[];
  now: number;
  /** Vehicles whose supervisor is late under the escalation rule; omitted when unknown. */
  supervisorLateVehicleIds?: ReadonlySet<string>;
}>;

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);

export function branchCompletion(cards: readonly DashboardCard[], branches: AdminDashboardInput["branches"], period: CompletionPeriod, now: number): BranchCompletion[] {
  const since = now - PERIOD_DAYS[period] * DAY_MS;
  return branches.map((branch) => {
    let handled = 0;
    let completed = 0;
    for (const card of cards) {
      if (card.branchId !== branch.id || Date.parse(card.openedAt) > now) continue;
      const closedAt = card.closedAt === null ? null : Date.parse(card.closedAt);
      if (closedAt !== null && closedAt < since) continue;
      handled += 1;
      if (closedAt !== null && closedAt <= now) completed += 1;
    }
    return { branchId: branch.id, name: branch.name, handled, completed, rate: percent(completed, handled) };
  });
}

export function adminDashboardSummary(input: AdminDashboardInput): AdminDashboardSummary {
  const { vehicles, cards, centers, branches, now } = input;
  const metrics = dashboardMetrics(vehicles, cards, centers, { branchId: "", period: 30 }, now);
  const open = cards.filter((card) => card.stage !== "closed");
  const waiting = open.filter((card) => card.stage === "to_workshop");

  const since = now - TURNAROUND_DAYS * DAY_MS;
  const durations = cards
    .filter((card) => card.closedAt !== null && Date.parse(card.closedAt) >= since && Date.parse(card.closedAt) <= now)
    .map((card) => (Date.parse(card.closedAt!) - Date.parse(card.workshopEntryAt ?? card.openedAt)) / 3_600_000)
    .filter((hours) => Number.isFinite(hours) && hours >= 0);

  const activeBranchIds = new Set(branches.map((branch) => branch.id));
  const lateVehicles = new Set(open.filter((card) => isPastDue(card, now)).map((card) => card.vehicleId));
  const withOpenCard = new Set(open.map((card) => card.vehicleId));
  const supervisorLate = input.supervisorLateVehicleIds ?? new Set<string>();
  const fleetStatus = { operational: 0, inMaintenance: 0, needsFollowUp: 0 };
  for (const vehicle of vehicles) {
    if (vehicle.status === "needs_follow_up" || lateVehicles.has(vehicle.id) || supervisorLate.has(vehicle.id)) fleetStatus.needsFollowUp += 1;
    else if (withOpenCard.has(vehicle.id) || vehicle.status === "in_maintenance") fleetStatus.inMaintenance += 1;
    else fleetStatus.operational += 1;
  }
  const atWorkshop = new Set(open.filter((card) => AT_WORKSHOP_STAGES.includes(card.stage)).map((card) => card.vehicleId)).size;

  return {
    vehicles: { total: metrics.vehicles, branches: metrics.branches, atWorkshop },
    cards: { open: metrics.openCards, total: cards.length, pastDue: metrics.pastDue },
    waitingWorkshop: { count: waiting.length, pastDue: waiting.filter((card) => isPastDue(card, now)).length, onHold: metrics.onHold },
    needsAction: { count: metrics.needsAction, urgent: metrics.urgent, high: metrics.high },
    turnaround: {
      hours: durations.length ? Math.round((durations.reduce((sum, hours) => sum + hours, 0) / durations.length) * 10) / 10 : null,
      centers: metrics.activeCenters,
    },
    branches: { active: branches.length, covered: new Set(vehicles.map((vehicle) => vehicle.branchId).filter((id) => activeBranchIds.has(id))).size },
    atWorkshop: { count: atWorkshop, fleetPercent: percent(atWorkshop, vehicles.length) },
    lateVehicles: { count: lateVehicles.size, needsFollowUp: fleetStatus.needsFollowUp },
    fleetStatus,
    completion: {
      week: branchCompletion(cards, branches, "week", now),
      month: branchCompletion(cards, branches, "month", now),
      year: branchCompletion(cards, branches, "year", now),
    },
  };
}

export function adminFinancialSummary(cards: readonly MoneyCard[]): AdminFinancialSummary {
  const totals = sumFinancials(cards.map((card, index) => ({
    id: String(index), vehicleId: card.vehicleId, branchId: card.branchId, openedAt: 0, closedAt: null, dueAt: null,
    estimatedCostSar: card.estimatedCostSar, paidSar: card.paidSar,
  })));
  const costed = cards.filter((card) => card.estimatedCostSar !== null || card.paidSar > 0);
  const estimate = totals.estimatedCostSar;
  return {
    ...totals,
    branches: new Set(costed.map((card) => card.branchId)).size,
    vehicles: new Set(costed.map((card) => card.vehicleId)).size,
    paidPercent: estimate ? percent(totals.paidToDateSar, estimate) : null,
    outstandingPercent: estimate && totals.outstandingSar !== null ? percent(totals.outstandingSar, estimate) : null,
  };
}
