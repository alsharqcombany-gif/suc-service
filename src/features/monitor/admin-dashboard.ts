import { AT_WORKSHOP_STAGES, isPastDue } from "../maintenance/model";
import { sumFinancials, type ReportFinancials } from "../reports/model";
import { dashboardMetrics, DEFAULT_PERIOD, type DashboardCard, type DashboardPeriod, type DashboardCenter, type DashboardVehicle } from "./dashboard";

/**
 * Admin dashboard (pure, no I/O): the summary cards and charts, derived only
 * from stored vehicles, maintenance cards, active maintenance centers, and
 * branches. Shares its definitions with the Follow-up dashboard
 * (`dashboardMetrics`), the workshop page (turnaround), and Reports (money).
 *
 * Definitions:
 * - "Waiting for the workshop": open cards in the `to_workshop` stage.
 * - Filters: the branch filter scopes every figure to one branch (fleet,
 *   cards, centers serving it, completion rows). The period filter (7/30/90
 *   days) sets the turnaround window; the other cards are current counts.
 * - "Workshop turnaround": mean hours from workshop entry (or opening when
 *   no entry was recorded) to closing, for cards closed in the period.
 *   There is no stored service agreement, so "within agreement" has no value.
 * - "Completion by branch": of the cards a branch handled in the period
 *   (open at some point in it), the share closed in it. No cards → no rate.
 * - "Completion trend": the same rate for the cards in scope (one branch when
 *   filtered), per equal slot of the period, oldest first: a week in 7 days,
 *   a month (30 days) in 6 slots of 5 days, a year in 12 slots.
 * - "Needs follow-up" (one definition for the fleet pie and the cards): the
 *   vehicle is flagged by its supervisor, has an overdue open card, or its
 *   supervisor is late under the escalation rule (./escalation.ts). The pie
 *   splits the fleet without overlap: needs follow-up, else in maintenance
 *   (an open card or stored status), else operational.
 * - Money: every recorded card (estimate, paid to date, outstanding on cards
 *   with an estimate), as in Reports. Only for viewers with `reports:financial`.
 */

const DAY_MS = 24 * 60 * 60_000;

export const COMPLETION_PERIODS = ["week", "month", "year"] as const;
export type CompletionPeriod = (typeof COMPLETION_PERIODS)[number];
const PERIOD_DAYS: Readonly<Record<CompletionPeriod, number>> = { week: 7, month: 30, year: 365 };

export type BranchCompletion = Readonly<{ branchId: string; name: string; handled: number; completed: number; rate: number | null }>;

/** One slot of the completion trend: [start, end] in epoch ms. */
export type CompletionPoint = Readonly<{ start: number; end: number; handled: number; completed: number; rate: number | null }>;

const TREND_SLOTS: Readonly<Record<CompletionPeriod, number>> = { week: 7, month: 6, year: 12 };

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
  /** Completion rate over time for every card in scope (the selected branch, or all). */
  trend: Readonly<Record<CompletionPeriod, CompletionPoint[]>>;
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
  /** Limit every figure to one branch; empty or omitted for all branches. */
  branchId?: string;
  /** Turnaround window in days; defaults to the dashboard's default period. */
  period?: DashboardPeriod;
}>;

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);

/** Cards handled in [since, until] (opened by its end, not closed before its start) and how many of them closed in it. */
function completionIn(cards: readonly DashboardCard[], since: number, until: number) {
  let handled = 0;
  let completed = 0;
  for (const card of cards) {
    if (Date.parse(card.openedAt) > until) continue;
    const closedAt = card.closedAt === null ? null : Date.parse(card.closedAt);
    if (closedAt !== null && closedAt < since) continue;
    handled += 1;
    if (closedAt !== null && closedAt <= until) completed += 1;
  }
  return { handled, completed, rate: percent(completed, handled) };
}

export function branchCompletion(cards: readonly DashboardCard[], branches: AdminDashboardInput["branches"], period: CompletionPeriod, now: number): BranchCompletion[] {
  const since = now - PERIOD_DAYS[period] * DAY_MS;
  return branches.map((branch) => ({
    branchId: branch.id,
    name: branch.name,
    ...completionIn(cards.filter((card) => card.branchId === branch.id), since, now),
  }));
}

/** The period split into equal slots ending at `now`, oldest first; slots do not overlap. */
export function completionTrend(cards: readonly DashboardCard[], period: CompletionPeriod, now: number): CompletionPoint[] {
  const slots = TREND_SLOTS[period];
  const size = (PERIOD_DAYS[period] * DAY_MS) / slots;
  return Array.from({ length: slots }, (_, index) => {
    const end = Math.round(now - (slots - 1 - index) * size);
    const start = Math.round(end - size) + 1;
    return { start, end, ...completionIn(cards, start, end) };
  });
}

export function adminDashboardSummary(input: AdminDashboardInput): AdminDashboardSummary {
  const { now } = input;
  const branchId = input.branchId ?? "";
  const period = input.period ?? DEFAULT_PERIOD;
  const own = <T extends { branchId: string | null }>(item: T) => !branchId || item.branchId === branchId;
  const vehicles = input.vehicles.filter(own);
  const cards = input.cards.filter(own);
  // Centers without a branch serve every branch.
  const centers = input.centers.filter((center) => center.branchId === null || own(center));
  const branches = input.branches.filter((branch) => !branchId || branch.id === branchId);
  const metrics = dashboardMetrics(vehicles, cards, centers, { branchId: "", period }, now);
  const open = cards.filter((card) => card.stage !== "closed");
  const waiting = open.filter((card) => card.stage === "to_workshop");

  const since = now - period * DAY_MS;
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
    trend: {
      week: completionTrend(cards, "week", now),
      month: completionTrend(cards, "month", now),
      year: completionTrend(cards, "year", now),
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
