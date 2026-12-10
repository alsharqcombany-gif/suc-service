import { test } from "node:test";
import assert from "node:assert/strict";
import { adminDashboardSummary, adminFinancialSummary, branchCompletion } from "./admin-dashboard";
import type { DashboardCard, DashboardVehicle } from "./dashboard";

const NOW = Date.parse("2026-12-10T09:00:00Z");
const DAY = 24 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const vehicle = (id: string, extra: Partial<DashboardVehicle> = {}): DashboardVehicle => ({
  id, plate: `P-${id}`, description: null, status: "operational", branchId: "b1", branchName: "الرياض",
  supervisorName: null, updatedAt: iso(NOW - DAY), ...extra,
});

const card = (id: string, vehicleId: string, extra: Partial<DashboardCard> = {}): DashboardCard => ({
  id, number: 1, vehicleId, branchId: "b1", stage: "in_progress", holdReason: null, priority: "medium", faultType: "damage",
  centerName: null, dueAt: null, workshopEntryAt: null, followUpAfterHours: null,
  openedAt: iso(NOW - 3 * DAY), stageChangedAt: iso(NOW - 3 * DAY), updatedAt: iso(NOW - DAY), closedAt: null, ...extra,
});

const branches = [{ id: "b1", name: "الرياض" }, { id: "b2", name: "جدة" }, { id: "b3", name: "طريف" }];

test("summary: fleet, cards, waiting, late vehicles, and coverage from stored data", () => {
  const vehicles = [
    vehicle("a", { status: "in_maintenance" }),
    vehicle("b", { status: "needs_follow_up", branchId: "b2" }),
    vehicle("c"),
    vehicle("d"),
  ];
  const cards = [
    card("1", "a", { priority: "urgent", dueAt: iso(NOW - DAY) }),
    card("2", "b", { branchId: "b2", stage: "to_workshop", dueAt: iso(NOW - DAY) }),
    card("3", "c", { stage: "on_hold", holdReason: "parts", priority: "high" }),
    card("4", "d", { stage: "closed", closedAt: iso(NOW - DAY), openedAt: iso(NOW - 3 * DAY), workshopEntryAt: iso(NOW - 2 * DAY) }),
  ];
  const summary = adminDashboardSummary({ vehicles, cards, centers: [{ id: "w", name: "W", branchId: null }], branches, now: NOW });

  assert.deepEqual(summary.vehicles, { total: 4, branches: 2, atWorkshop: 1 });
  assert.deepEqual(summary.cards, { open: 3, total: 4, pastDue: 2 });
  assert.deepEqual(summary.waitingWorkshop, { count: 1, pastDue: 1, onHold: 1 });
  assert.deepEqual(summary.needsAction, { count: 2, urgent: 1, high: 1 });
  // Closed card: workshop entry → closing = 24 h.
  assert.deepEqual(summary.turnaround, { hours: 24, centers: 1 });
  assert.deepEqual(summary.branches, { active: 3, covered: 2 });
  assert.deepEqual(summary.atWorkshop, { count: 1, fleetPercent: 25 });
  // Needs follow-up: a (overdue) and b (flagged and overdue); c has an open card; d is operational.
  assert.deepEqual(summary.lateVehicles, { count: 2, needsFollowUp: 2 });
  assert.deepEqual(summary.fleetStatus, { operational: 1, inMaintenance: 1, needsFollowUp: 2 });
});

test("summary: empty data gives zeros and no rates or turnaround", () => {
  const summary = adminDashboardSummary({ vehicles: [], cards: [], centers: [], branches, now: NOW });
  assert.equal(summary.turnaround.hours, null);
  assert.equal(summary.atWorkshop.fleetPercent, null);
  assert.ok(summary.completion.month.every((row) => row.rate === null && row.handled === 0));
});

test("completion: share of cards handled in the period that were closed in it", () => {
  const cards = [
    card("1", "a", { stage: "closed", closedAt: iso(NOW - 2 * DAY) }),
    card("2", "a", { stage: "closed", closedAt: iso(NOW - 20 * DAY), openedAt: iso(NOW - 25 * DAY) }),
    card("3", "a"),
    card("4", "a", { stage: "closed", closedAt: iso(NOW - 400 * DAY), openedAt: iso(NOW - 410 * DAY) }),
    card("5", "x", { branchId: "b2", openedAt: iso(NOW + DAY) }),
  ];
  const week = branchCompletion(cards, branches, "week", NOW);
  assert.deepEqual(week[0], { branchId: "b1", name: "الرياض", handled: 2, completed: 1, rate: 50 });
  // Cards opened in the future and branches without cards have no rate.
  assert.equal(week[1].rate, null);
  assert.equal(week[2].handled, 0);
  const month = branchCompletion(cards, branches, "month", NOW);
  assert.equal(month[0].handled, 3);
  assert.equal(month[0].completed, 2);
  assert.equal(month[0].rate, 67);
  // A card closed over a year ago is outside every period.
  assert.equal(branchCompletion(cards, branches, "year", NOW)[0].handled, 3);
});

test("money: estimate, paid, outstanding on estimated cards, and shares", () => {
  const money = adminFinancialSummary([
    { branchId: "b1", vehicleId: "a", estimatedCostSar: 1000, paidSar: 400 },
    { branchId: "b2", vehicleId: "b", estimatedCostSar: 1000, paidSar: 0 },
    { branchId: "b2", vehicleId: "c", estimatedCostSar: null, paidSar: 100 },
    { branchId: "b3", vehicleId: "d", estimatedCostSar: null, paidSar: 0 },
  ]);
  assert.equal(money.estimatedCostSar, 2000);
  assert.equal(money.paidToDateSar, 500);
  assert.equal(money.outstandingSar, 1600);
  assert.equal(money.paidPercent, 25);
  assert.equal(money.outstandingPercent, 80);
  assert.equal(money.branches, 2);
  assert.equal(money.vehicles, 3);
});

test("money: no estimates gives no totals or shares", () => {
  const money = adminFinancialSummary([]);
  assert.equal(money.estimatedCostSar, null);
  assert.equal(money.outstandingSar, null);
  assert.equal(money.paidPercent, null);
});

test("fleet status: a late supervisor puts the vehicle in needs follow-up; slices never overlap", () => {
  const vehicles = [vehicle("a", { status: "in_maintenance" }), vehicle("b"), vehicle("c", { status: "needs_follow_up" })];
  const cards = [card("1", "a"), card("2", "b", { stage: "closed", closedAt: iso(NOW - DAY) })];
  const base = { vehicles, cards, centers: [], branches, now: NOW };
  assert.deepEqual(adminDashboardSummary(base).fleetStatus, { operational: 1, inMaintenance: 1, needsFollowUp: 1 });
  const late = adminDashboardSummary({ ...base, supervisorLateVehicleIds: new Set(["a"]) });
  assert.deepEqual(late.fleetStatus, { operational: 1, inMaintenance: 0, needsFollowUp: 2 });
  assert.equal(late.fleetStatus.operational + late.fleetStatus.inMaintenance + late.fleetStatus.needsFollowUp, vehicles.length);
});
