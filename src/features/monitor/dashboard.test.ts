import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardMetrics, EMPTY_ROW_FILTERS, filterRows, findSearchTarget, followUpRows, rowOptions, parsePeriod, recentEvents, searchRows, type DashboardCard, type DashboardEvent, type DashboardVehicle } from "./dashboard";

const NOW = Date.parse("2026-12-07T09:00:00Z");
const DAY = 24 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const vehicle = (id: string, extra: Partial<DashboardVehicle> = {}): DashboardVehicle => ({
  id, plate: `P-${id}`, description: null, status: "operational", branchId: "b1", branchName: "الرياض",
  supervisorName: "أحمد", updatedAt: "2026-12-01T00:00:00Z", ...extra,
});

const card = (id: string, vehicleId: string, extra: Partial<DashboardCard> = {}): DashboardCard => ({
  id, number: 1000, vehicleId, branchId: "b1", stage: "in_progress", holdReason: null, priority: "medium", faultType: "damage", faultTypeNames: null,
  centerName: "ورشة", dueAt: null, workshopEntryAt: "2026-12-02T00:00:00Z", followUpAfterHours: null,
  openedAt: "2026-12-02T00:00:00Z", stageChangedAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-05T00:00:00Z", closedAt: null, ...extra,
});

test("period: only 7, 30, or 90 days; anything else falls back to 30", () => {
  assert.equal(parsePeriod("7"), 7);
  assert.equal(parsePeriod(90), 90);
  assert.equal(parsePeriod("14"), 30);
  assert.equal(parsePeriod(undefined), 30);
});

test("follow-up rows: open card or flagged vehicle only, flagged then late first", () => {
  const vehicles = [vehicle("a"), vehicle("b"), vehicle("c", { status: "needs_follow_up" }), vehicle("d")];
  const cards = [
    card("1", "a"),
    card("2", "b", { dueAt: iso(NOW - DAY) }),
    card("3", "d", { stage: "closed", closedAt: iso(NOW - DAY) }),
  ];
  const rows = followUpRows(vehicles, cards, NOW);
  assert.deepEqual(rows.map((row) => row.vehicleId), ["c", "b", "a"]);
  assert.equal(rows[0].flagged, true);
  assert.equal(rows[0].cardId, null);
  assert.equal(rows[1].late, true);
  assert.equal(rows[2].cardCount, 1);
});

test("follow-up rows: only vehicles on the road flash red, and come first (2026-12-17)", () => {
  const vehicles = [
    vehicle("quiet"),
    vehicle("card"),
    vehicle("road", { onTrip: true }),
    vehicle("delay", { delayed: true }),
    vehicle("flag", { status: "needs_follow_up" }),
  ];
  const rows = followUpRows(vehicles, [card("1", "card")], NOW);
  // A vehicle with no card, flag, delay, or trip is not listed.
  assert.deepEqual(rows.map((row) => row.vehicleId), ["road", "flag", "delay", "card"]);
  assert.deepEqual(rows.map((row) => row.alerting), [true, false, false, false]);
  assert.equal(rows[0].onTrip, true);
  assert.equal(rows[0].cardId, null);
  assert.equal(rows[2].delayed, true);
  // A late card alone does not flash; on the road it does, whatever else is true.
  const late = followUpRows([vehicle("a")], [card("1", "a", { dueAt: iso(NOW - DAY) })], NOW);
  assert.equal(late[0].alerting, false);
  // On the road, the row carries the traveler (their tracking page); off the road, none.
  const traveling = followUpRows([vehicle("t", { onTrip: true, tripDriverId: "u1" }), vehicle("f", { status: "needs_follow_up", tripDriverId: "u2" })], [], NOW);
  assert.deepEqual(traveling.map((row) => row.tripDriverId), ["u1", null]);
  const lateOnRoad = followUpRows([vehicle("a", { onTrip: true, delayed: true })], [card("1", "a", { dueAt: iso(NOW - DAY) })], NOW);
  assert.equal(lateOnRoad[0].alerting, true);
});

test("row filters: status, center, fault type, supervisor; options are distinct and sorted", () => {
  const vehicles = [
    vehicle("a", { onTrip: true, supervisorName: "خالد" }),
    vehicle("b", { status: "needs_follow_up" }),
    vehicle("c"),
  ];
  const rows = followUpRows(vehicles, [card("1", "c", { centerName: "ورشة ب", faultType: "mechanical", dueAt: iso(NOW - DAY) })], NOW);
  const ids = (filters: Partial<typeof EMPTY_ROW_FILTERS>) => filterRows(rows, { ...EMPTY_ROW_FILTERS, ...filters }).map((row) => row.vehicleId).sort();
  assert.deepEqual(ids({}), ["a", "b", "c"]);
  assert.deepEqual(ids({ status: "on_road" }), ["a"]);
  assert.deepEqual(ids({ status: "flagged" }), ["b"]);
  assert.deepEqual(ids({ status: "late" }), ["c"]);
  assert.deepEqual(ids({ status: "in_workshop" }), ["c"]);
  assert.deepEqual(ids({ status: "no_card" }), ["a", "b"]);
  assert.deepEqual(ids({ center: "ورشة ب", faultType: "mechanical" }), ["c"]);
  assert.deepEqual(ids({ supervisor: "خالد" }), ["a"]);
  assert.deepEqual(ids({ supervisor: "خالد", status: "late" }), []);
  assert.deepEqual(rowOptions(rows, (row) => row.supervisorName), ["أحمد", "خالد"].sort((x, y) => x.localeCompare(y)));
  assert.deepEqual(rowOptions(rows, (row) => row.centerName), ["ورشة ب"]);
});

test("search: rows by plate, supervisor, or center; target prefers an exact plate, then a center", () => {
  const vehicles = [vehicle("a", { plate: "ABC 1" }), vehicle("b", { plate: "ABC 12", supervisorName: "خالد" })];
  const rows = followUpRows(vehicles, [card("1", "a"), card("2", "b")], NOW);
  assert.equal(searchRows(rows, "خالد").length, 1);
  assert.equal(searchRows(rows, "ورشة").length, 2);
  assert.equal(searchRows(rows, " ").length, 2);
  assert.deepEqual(findSearchTarget(vehicles, [], "abc 12"), { kind: "vehicle", id: "b" });
  assert.deepEqual(findSearchTarget(vehicles, [{ id: "c1", name: "ورشة جدة", branchId: null }], "جدة"), { kind: "center", id: "c1" });
  assert.equal(findSearchTarget(vehicles, [], "zzz"), null);
});

test("metrics: branch filter, period windows, follow-up due, priorities, repair time", () => {
  const vehicles = [vehicle("a"), vehicle("b"), vehicle("c", { branchId: "b2", status: "needs_follow_up" })];
  const cards = [
    card("1", "a", { priority: "urgent", dueAt: iso(NOW - DAY), followUpAfterHours: 24 }),
    card("2", "b", { stage: "on_hold", holdReason: "parts", priority: "high", openedAt: iso(NOW - 40 * DAY) }),
    card("3", "b", { stage: "closed", openedAt: iso(NOW - 3 * DAY), closedAt: iso(NOW - 2 * DAY) }),
    card("4", "c", { branchId: "b2", stage: "closed", openedAt: iso(NOW - 60 * DAY), closedAt: iso(NOW - 45 * DAY) }),
  ];
  const centers = [{ id: "x", name: "x", branchId: "b1" }, { id: "y", name: "y", branchId: null }, { id: "z", name: "z", branchId: "b2" }];

  const all = dashboardMetrics(vehicles, cards, centers, { branchId: "", period: 30 }, NOW);
  assert.equal(all.vehicles, 3);
  assert.equal(all.branches, 2);
  assert.equal(all.openCards, 2);
  assert.equal(all.atWorkshop, 1);
  assert.equal(all.pastDue, 1);
  assert.equal(all.followUpDue, 1);
  assert.equal(all.onHold, 1);
  assert.equal(all.waitingParts, 1);
  assert.equal(all.needsAction, 2);
  assert.equal(all.urgent, 1);
  assert.equal(all.high, 1);
  assert.equal(all.openedInPeriod, 2);
  assert.equal(all.closedInPeriod, 1);
  assert.equal(all.averageRepairHours, 24);
  assert.equal(all.activeCenters, 3);

  const b2 = dashboardMetrics(vehicles, cards, centers, { branchId: "b2", period: 90 }, NOW);
  assert.equal(b2.vehicles, 1);
  assert.equal(b2.openCards, 0);
  assert.equal(b2.closedInPeriod, 1);
  assert.equal(b2.averageRepairHours, 15 * 24);
  assert.equal(b2.activeCenters, 2);

  const none = dashboardMetrics(vehicles, cards, centers, { branchId: "b2", period: 7 }, NOW);
  assert.equal(none.averageRepairHours, null);
});

test("recent events: branch and period only, newest first", () => {
  const event = (id: number, days: number, branchId = "b1"): DashboardEvent => ({
    id, cardId: "1", cardNumber: 1000, plate: "P", branchId, branchName: "x", kind: "updated", fromStage: null, toStage: null, actor: "a", createdAt: iso(NOW - days * DAY),
  });
  const events = [event(1, 10), event(2, 1), event(3, 2, "b2"), event(4, 40)];
  assert.deepEqual(recentEvents(events, { branchId: "", period: 30 }, NOW).map((item) => item.id), [2, 3, 1]);
  assert.deepEqual(recentEvents(events, { branchId: "b1", period: 7 }, NOW).map((item) => item.id), [2]);
});
