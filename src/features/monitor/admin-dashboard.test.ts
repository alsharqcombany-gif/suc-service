import { test } from "node:test";
import assert from "node:assert/strict";
import { adminDashboardSummary, adminFinancialSummary, branchCompletion, completionTrend } from "./admin-dashboard";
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

test("summary: branch filter scopes every figure; period sets the turnaround window", () => {
  const vehicles = [vehicle("a"), vehicle("b", { branchId: "b2" })];
  const cards = [
    card("1", "a", { priority: "urgent" }),
    card("2", "b", { branchId: "b2", stage: "closed", closedAt: iso(NOW - 10 * DAY), openedAt: iso(NOW - 12 * DAY), workshopEntryAt: iso(NOW - 11 * DAY) }),
  ];
  const centers = [{ id: "w1", name: "W1", branchId: null }, { id: "w2", name: "W2", branchId: "b1" }, { id: "w3", name: "W3", branchId: "b2" }];
  const input = { vehicles, cards, centers, branches, now: NOW };

  const b2 = adminDashboardSummary({ ...input, branchId: "b2" });
  assert.deepEqual(b2.vehicles, { total: 1, branches: 1, atWorkshop: 0 });
  assert.deepEqual(b2.cards, { open: 0, total: 1, pastDue: 0 });
  assert.deepEqual(b2.branches, { active: 1, covered: 1 });
  assert.equal(b2.turnaround.centers, 2);
  assert.deepEqual(b2.completion.month.map((row) => row.branchId), ["b2"]);

  // Closed 10 days ago: inside 30 days, outside 7.
  assert.equal(adminDashboardSummary({ ...input, period: 30 }).turnaround.hours, 24);
  assert.equal(adminDashboardSummary({ ...input, period: 7 }).turnaround.hours, null);
  assert.equal(adminDashboardSummary(input).needsAction.urgent, 1);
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

test("trend: completion per slot of the period, oldest first, without overlap", () => {
  const cards = [
    // Open all week: handled every day, never completed.
    card("1", "a", { openedAt: iso(NOW - 10 * DAY) }),
    // Opened 5.5 days ago, closed 4.5 days ago: handled in slots 2 and 3, completed in slot 3.
    card("2", "a", { stage: "closed", openedAt: iso(NOW - 5.5 * DAY), closedAt: iso(NOW - 4.5 * DAY) }),
    // Closed 2 hours ago: completed in the last slot.
    card("3", "a", { stage: "closed", openedAt: iso(NOW - 0.5 * DAY), closedAt: iso(NOW - 2 * 3_600_000) }),
  ];
  const week = completionTrend(cards, "week", NOW);
  assert.equal(week.length, 7);
  assert.equal(week[6].end, NOW);
  assert.equal(week[0].start, NOW - 7 * DAY + 1);
  for (let index = 1; index < week.length; index += 1) assert.equal(week[index].start, week[index - 1].end + 1);
  assert.deepEqual(week.map((point) => point.rate), [0, 0, 50, 0, 0, 0, 50]);
  assert.deepEqual(week.map((point) => point.handled), [1, 2, 2, 1, 1, 1, 2]);
  assert.equal(completionTrend(cards, "month", NOW).length, 6);
  assert.equal(completionTrend(cards, "year", NOW).length, 12);
  // No cards → no rate in any slot.
  assert.ok(completionTrend([], "month", NOW).every((point) => point.rate === null && point.handled === 0));
});

test("summary: the trend covers only the selected branch", () => {
  const cards = [card("1", "a", { stage: "closed", closedAt: iso(NOW - DAY) }), card("2", "b", { branchId: "b2" })];
  const summary = adminDashboardSummary({ vehicles: [], cards, centers: [], branches, now: NOW, branchId: "b1" });
  assert.equal(summary.trend.week.at(-1)?.rate, null);
  assert.equal(summary.trend.week[5].rate, 100);
  assert.equal(summary.trend.week[5].handled, 1);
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
