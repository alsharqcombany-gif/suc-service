import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateArrival, filterTrips, needsTripScan, taskTripReady, TRIP_CURSOR, tripStatsOf, parseExpectedArrival, parseOdometer, parseTripDestination, parseTripPurpose, requiresOdometer, tripDistanceKm, tripScopeOf, tripStats, tripStatus, type MyTrip } from "./model";

const now = Date.parse("2026-12-06T10:00:00Z");

test("trip status: completed, stopped, late, active", () => {
  assert.equal(tripStatus({ endedAt: "2026-12-06T09:00:00Z", expectedArrivalAt: null }, true, now), "completed");
  assert.equal(tripStatus({ endedAt: null, expectedArrivalAt: "2026-12-06T09:00:00Z" }, true, now), "stopped");
  assert.equal(tripStatus({ endedAt: null, expectedArrivalAt: "2026-12-06T09:00:00Z" }, false, now), "late");
  assert.equal(tripStatus({ endedAt: null, expectedArrivalAt: null }, false, now), "active");
  assert.equal(tripStatus({ endedAt: null, expectedArrivalAt: "2026-12-06T11:00:00Z" }, false, now), "active");
});

test("arrival estimate needs movement", () => {
  assert.equal(estimateArrival(10_000, 10, now), "2026-12-06T10:16:40.000Z");
  assert.equal(estimateArrival(10_000, 0.5, now), null);
  assert.equal(estimateArrival(null, 10, now), null);
});

test("expected arrival is Saudi time and within the next seven days", () => {
  assert.equal(parseExpectedArrival("", now), null);
  assert.equal(parseExpectedArrival("2026-12-06T15:00", now), "2026-12-06T12:00:00.000Z");
  assert.equal(parseExpectedArrival("2026-12-06T12:00", now), undefined);
  assert.equal(parseExpectedArrival("2026-12-20T12:00", now), undefined);
  assert.equal(parseExpectedArrival("garbage", now), undefined);
});

test("filters and stats", () => {
  const base: MyTrip = { id: "1", number: 2001, travelerId: "u1", traveler: "أحمد", isMine: true, vehicleId: null, plate: "ABC 1", vehicleDescription: null, vehicleStatus: null, cardId: null, cardNumber: null, origin: null, destination: "جدة", branchId: "b1", branchName: "جدة", startedAt: null, endedAt: null, expectedArrivalAt: null, startOdometerKm: null, endOdometerKm: null, assignedTaskId: null, purpose: null, purposeNote: null, status: "active", remainingM: null, speedMps: null, estimatedArrivalAt: null };
  const trips: MyTrip[] = [
    base,
    { ...base, id: "2", number: 2002, traveler: "سعيد", plate: "XYZ 9", status: "late", branchId: "b2", cardNumber: 1005 },
    { ...base, id: "3", number: 2003, plate: "ABC 1", status: "completed" },
  ];
  assert.deepEqual(filterTrips(trips, { query: "mc-1005", status: "", branchId: "" }).map((t) => t.id), ["2"]);
  assert.deepEqual(filterTrips(trips, { query: "tr-2003", status: "", branchId: "" }).map((t) => t.id), ["3"]);
  assert.deepEqual(filterTrips(trips, { query: "", status: "", branchId: "b2" }).map((t) => t.id), ["2"]);
  assert.deepEqual(tripStats(trips), { active: 1, late: 1, onRoad: 2, completed: 1 });
  // Paged lists: the same counts from the open trips and the number of ended ones.
  assert.deepEqual(tripStatsOf(trips.filter((t) => t.endedAt === null && t.status !== "completed"), 1), tripStats(trips));
});

test("needsTripScan: only filters a SQL condition cannot give exactly", () => {
  assert.equal(needsTripScan({ query: "", status: "", branchId: "" }), false);
  assert.equal(needsTripScan({ query: "  ", status: "completed", branchId: "" }), false);
  assert.equal(needsTripScan({ query: "", status: "late", branchId: "" }), true);
  assert.equal(needsTripScan({ query: "", status: "", branchId: "b1" }), true);
  assert.equal(needsTripScan({ query: "abc", status: "", branchId: "" }), true);
});

test("trip cursor: created_at|id, any offset and precision", () => {
  assert.ok(TRIP_CURSOR.test("2026-12-13T05:03:00+00:00|6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b"));
  assert.ok(TRIP_CURSOR.test("2026-12-13T05:03:00.123456Z|6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b"));
  assert.ok(!TRIP_CURSOR.test("2026-12-13|6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b"));
  assert.ok(!TRIP_CURSOR.test("2026-12-13T05:03:00Z|1,id.gt.0"));
});

test("tripScopeOf: card managers see supervised trips; others only their own", () => {
  assert.equal(tripScopeOf(["trips:own", "tracking:report", "maintenance:manage"]), "supervised");
  assert.equal(tripScopeOf(["trips:own", "tracking:report", "work:submit"]), "own");
});

test("tripScopeOf: Drivers get the driver scope (2026-12-10)", () => {
  assert.equal(tripScopeOf(["trips:own", "tracking:report"], "driver"), "driver");
  assert.equal(tripScopeOf(["trips:own", "tracking:report"], "worker"), "own");
  // Card managers stay "supervised" whatever the role (Developer).
  assert.equal(tripScopeOf(["trips:own", "maintenance:manage"], "developer"), "supervised");
  assert.equal(requiresOdometer("driver"), true);
  assert.equal(requiresOdometer("own"), false);
});

test("parseOdometer: whole kilometres 0–9,999,999, Arabic digits and separators accepted", () => {
  assert.equal(parseOdometer("267810"), 267810);
  assert.equal(parseOdometer(" 267,810 "), 267810);
  assert.equal(parseOdometer("٢٦٧٨١٠"), 267810);
  assert.equal(parseOdometer(0), 0);
  assert.equal(parseOdometer(""), null);
  assert.equal(parseOdometer(undefined), null);
  assert.equal(parseOdometer("12.5"), undefined);
  assert.equal(parseOdometer("-1"), undefined);
  assert.equal(parseOdometer("10000000"), undefined);
  assert.equal(parseOdometer({}), undefined);
});

test("tripDistanceKm needs both readings", () => {
  assert.equal(tripDistanceKm({ startOdometerKm: 100, endOdometerKm: 142 }), 42);
  assert.equal(tripDistanceKm({ startOdometerKm: 100, endOdometerKm: null }), null);
  assert.equal(tripDistanceKm({ startOdometerKm: null, endOdometerKm: 5 }), null);
});

test("destination: a geofenced zone or a named map point", () => {
  const id = "4F6C1E1A-1C2B-4C3D-8E9F-0A1B2C3D4E5F";
  assert.deepEqual(parseTripDestination({ type: "branch", id }), { type: "branch", id: id.toLowerCase() });
  assert.deepEqual(parseTripDestination({ type: "center", id: id.toLowerCase() }), { type: "center", id: id.toLowerCase() });
  assert.equal(parseTripDestination({ type: "branch", id: "x" }), null);
  assert.deepEqual(parseTripDestination({ type: "point", lat: 24.7, lng: 46.7, name: "  مستودع   العميل " }), { type: "point", lat: 24.7, lng: 46.7, name: "مستودع العميل" });
  assert.equal(parseTripDestination({ type: "point", lat: 24.7, lng: 46.7, name: "  " }), null);
  assert.equal(parseTripDestination({ type: "point", lat: 24.7, lng: 46.7, name: "x".repeat(201) }), null);
  assert.equal(parseTripDestination({ type: "point", lat: "24.7", lng: 46.7, name: "A" }), null);
  assert.equal(parseTripDestination({ type: "point", lat: Number.NaN, lng: 46.7, name: "A" }), null);
  assert.equal(parseTripDestination({ type: "point", lat: 95, lng: 46.7, name: "A" }), null);
  assert.equal(parseTripDestination({ type: "address", name: "A" }), null);
  assert.equal(parseTripDestination(null), null);
});

test("parseTripPurpose accepts listed reasons and requires a written reason for other", () => {
  assert.deepEqual(parseTripPurpose("client_delivery", "ignored"), { purpose: "client_delivery", note: null });
  assert.deepEqual(parseTripPurpose("other", "  نقل   مستندات "), { purpose: "other", note: "نقل مستندات" });
  assert.equal(parseTripPurpose("other", " "), null);
  assert.equal(parseTripPurpose("other", "x".repeat(201)), null);
  assert.deepEqual(parseTripPurpose("other", "", true), { purpose: "other", note: null }, "a recorded reason needs no text");
  assert.deepEqual(parseTripPurpose("other", "نقل مستندات", true), { purpose: "other", note: null }, "a recording takes the text's place");
  assert.equal(parseTripPurpose("vacation", null, true), null);
  assert.equal(parseTripPurpose("vacation", null), null);
  assert.equal(parseTripPurpose(undefined, undefined), null);
});

test("a task's trip waits for the responsible person's shift and the start time", () => {
  const task = { status: "new", assignee_id: "a", awaits_shift: false, scheduled_at: null };
  assert.equal(taskTripReady(task, "a", now), true);
  assert.equal(taskTripReady({ ...task, awaits_shift: true }, "a", now), false);
  assert.equal(taskTripReady({ ...task, awaits_shift: true }, "backup", now), true, "the backup person may step in");
  assert.equal(taskTripReady({ ...task, scheduled_at: "2026-12-06T11:00:00Z" }, "backup", now), false);
  assert.equal(taskTripReady({ ...task, scheduled_at: "2026-12-06T09:00:00Z" }, "a", now), true);
  assert.equal(taskTripReady({ ...task, status: "in_progress", scheduled_at: "2026-12-06T11:00:00Z" }, "a", now), true);
});
