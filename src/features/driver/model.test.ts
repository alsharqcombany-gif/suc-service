import { test } from "node:test";
import assert from "node:assert/strict";
import type { MyTrip, TripAssignment } from "../trips/model";
import { currentVehicle, driverSummary, riyadhToday } from "./model";

// 2026-12-10 12:00 Riyadh = 09:00 UTC.
const NOW = Date.parse("2026-12-10T09:00:00Z");

function trip(id: string, over: Partial<MyTrip>): MyTrip {
  return {
    id, number: 1, travelerId: "d1", traveler: "سائق", isMine: true, vehicleId: "v1", plate: "ABC 1", vehicleDescription: null, vehicleStatus: null,
    cardId: null, cardNumber: null, origin: null, destination: "الورشة", branchId: null, branchName: null, startedAt: "2026-12-10T05:00:00Z", endedAt: null,
    expectedArrivalAt: null, startOdometerKm: null, endOdometerKm: null, assignedTaskId: null, purpose: null, purposeNote: null, status: "active", remainingM: null, speedMps: null, estimatedArrivalAt: null,
    ...over,
  };
}

const task = (taskId: string, vehicleId: string): TripAssignment => ({ taskId, description: "نقل", vehicleId, plate: null, vehicleDescription: null, cardNumber: null, canStart: true });

test("driverSummary counts today's trips in Riyadh time and odometer distance", () => {
  const trips = [
    trip("open", { startOdometerKm: 500 }),
    trip("today", { endedAt: "2026-12-10T06:00:00Z", startOdometerKm: 100, endOdometerKm: 130, status: "completed" }),
    // 23:30 Riyadh on Dec 9 — yesterday.
    trip("yesterday", { endedAt: "2026-12-09T20:30:00Z", startOdometerKm: 10, endOdometerKm: 20, status: "completed" }),
    // Ended by a card stage change: no arrival reading, adds no distance.
    trip("noReading", { endedAt: "2026-12-10T07:00:00Z", startOdometerKm: 200, status: "completed" }),
    trip("other", { isMine: false, endedAt: "2026-12-10T07:00:00Z", startOdometerKm: 0, endOdometerKm: 999, status: "completed" }),
  ];
  const summary = driverSummary(trips, [task("t1", "v2")], NOW);
  assert.equal(summary.assigned, 1);
  assert.equal(summary.ongoing, 1);
  assert.equal(summary.completedToday, 2);
  assert.equal(summary.distanceTodayKm, 30);
  assert.equal(summary.current?.id, "open");
  assert.deepEqual(summary.history.map((item) => item.id), ["noReading", "today", "yesterday"]);
});

test("currentVehicle: ongoing trip, then oldest open task, then latest trip", () => {
  const ended = trip("ended", { vehicleId: "v-last", endedAt: "2026-12-10T06:00:00Z" });
  assert.deepEqual(currentVehicle([trip("open", { vehicleId: "v-open", assignedTaskId: "t9" }), ended], [task("t1", "v-task")]), { vehicleId: "v-open", source: "trip", taskId: "t9" });
  assert.deepEqual(currentVehicle([ended], [task("t1", "v-task"), task("t2", "v-other")]), { vehicleId: "v-task", source: "task", taskId: "t1" });
  assert.deepEqual(currentVehicle([ended], []), { vehicleId: "v-last", source: "last", taskId: null });
  assert.equal(currentVehicle([trip("x", { vehicleId: null, endedAt: "2026-12-10T06:00:00Z" })], []), null);
});

test("riyadhToday: the Riyadh calendar day as a UTC interval", () => {
  // 02:00 Riyadh on Dec 10 is still Dec 9 in UTC.
  assert.deepEqual(riyadhToday(Date.parse("2026-12-09T23:00:00Z")), { start: "2026-12-09T21:00:00.000Z", end: "2026-12-10T21:00:00.000Z" });
  assert.deepEqual(riyadhToday(NOW), { start: "2026-12-09T21:00:00.000Z", end: "2026-12-10T21:00:00.000Z" });
});
