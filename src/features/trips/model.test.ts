import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateArrival, filterTrips, parseExpectedArrival, tripScopeOf, tripStats, tripStatus, type MyTrip } from "./model";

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
  const base: MyTrip = { id: "1", number: 2001, travelerId: "u1", traveler: "أحمد", isMine: true, plate: "ABC 1", vehicleDescription: null, vehicleStatus: null, cardId: null, cardNumber: null, origin: null, destination: "جدة", branchId: "b1", branchName: "جدة", startedAt: null, endedAt: null, expectedArrivalAt: null, status: "active", remainingM: null, speedMps: null, estimatedArrivalAt: null };
  const trips: MyTrip[] = [
    base,
    { ...base, id: "2", number: 2002, traveler: "سعيد", plate: "XYZ 9", status: "late", branchId: "b2", cardNumber: 1005 },
    { ...base, id: "3", number: 2003, plate: "ABC 1", status: "completed" },
  ];
  assert.deepEqual(filterTrips(trips, { query: "mc-1005", status: "", branchId: "" }).map((t) => t.id), ["2"]);
  assert.deepEqual(filterTrips(trips, { query: "tr-2003", status: "", branchId: "" }).map((t) => t.id), ["3"]);
  assert.deepEqual(filterTrips(trips, { query: "", status: "", branchId: "b2" }).map((t) => t.id), ["2"]);
  assert.deepEqual(tripStats(trips), { active: 1, late: 1, onRoad: 2, completed: 1 });
});

test("tripScopeOf: card managers see supervised trips; others only their own", () => {
  assert.equal(tripScopeOf(["trips:own", "tracking:report", "maintenance:manage"]), "supervised");
  assert.equal(tripScopeOf(["trips:own", "tracking:report", "work:submit"]), "own");
});
