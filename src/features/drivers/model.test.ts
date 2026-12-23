import assert from "node:assert/strict";
import test from "node:test";
import { driverActivity, driverTotals, filterDrivers, summarizeDrivers, tripKm, type DriverAccount, type DriverTrip } from "./model";

const TODAY = "2026-12-21T21:00:00.000Z"; // 2026-12-22 00:00 Asia/Riyadh
const trip = (patch: Partial<DriverTrip> & Pick<DriverTrip, "id" | "driverId">): DriverTrip => ({
  number: 1, vehicle: "ABC 123", branch: "Riyadh", origin: "A", destination: "B", purpose: null,
  startedAt: "2026-12-22T06:00:00.000Z", endedAt: null, startKm: null, endKm: null, closeReason: null, ...patch,
});
const driver = (id: string, name: string, patch: Partial<DriverAccount> = {}): DriverAccount => ({ id, name, branch: "Riyadh", phone: null, suspended: false, ...patch });

test("distance comes only from both odometer readings", () => {
  assert.equal(tripKm({ startKm: 100, endKm: 142 }), 42);
  assert.equal(tripKm({ startKm: 100, endKm: null }), null);
  assert.equal(tripKm({ startKm: null, endKm: 5 }), null);
});

test("summarizes each driver's status and today's trips, on the road first", () => {
  const trips = [
    trip({ id: "t1", driverId: "b", startedAt: "2026-12-22T05:00:00.000Z", endedAt: "2026-12-22T06:00:00.000Z", startKm: 10, endKm: 40 }),
    trip({ id: "t2", driverId: "b", startedAt: "2026-12-22T07:00:00.000Z" }),
    trip({ id: "t3", driverId: "a", startedAt: "2026-12-20T07:00:00.000Z", endedAt: "2026-12-20T08:00:00.000Z", startKm: 1, endKm: 2 }),
  ];
  const [first, second, third] = summarizeDrivers([driver("a", "Ahmad"), driver("b", "Badr"), driver("c", "Carim", { suspended: true })], trips, TODAY, "en");
  assert.equal(first.id, "b");
  assert.equal(first.status, "onTrip");
  assert.equal(first.currentTrip?.id, "t2");
  assert.equal(first.tripsToday, 2);
  assert.equal(first.completedToday, 1);
  assert.equal(first.kmToday, 30);
  assert.equal(second.id, "a");
  assert.equal(second.status, "available");
  assert.equal(second.tripsToday, 0);
  assert.equal(second.kmToday, 0, "yesterday's trip is not today's distance");
  assert.equal(second.lastTripAt, "2026-12-20T07:00:00.000Z");
  assert.equal(third.status, "suspended");
  assert.equal(third.lastTripAt, null);
  assert.deepEqual(driverTotals([first, second, third]), { drivers: 3, onTrip: 1, available: 1, tripsToday: 2, completedToday: 1, kmToday: 30 });
});

test("a trip of an account that is not listed never appears in its summary", () => {
  const [only] = summarizeDrivers([driver("a", "Ahmad")], [trip({ id: "x", driverId: "someone-else" })], TODAY);
  assert.equal(only.currentTrip, null);
  assert.equal(only.tripsToday, 0);
});

test("activity lists starts and ends newest first", () => {
  const events = driverActivity([
    trip({ id: "t1", driverId: "a", startedAt: "2026-12-22T05:00:00.000Z", endedAt: "2026-12-22T06:00:00.000Z" }),
    trip({ id: "t2", driverId: "b", startedAt: "2026-12-22T07:00:00.000Z" }),
  ], 10);
  assert.deepEqual(events.map((event) => event.key), ["t2:s", "t1:e", "t1:s"]);
  assert.equal(driverActivity([trip({ id: "t1", driverId: "a" })], 0).length, 0);
});

test("directory search and status filter", () => {
  const list = summarizeDrivers([driver("a", "Ahmad", { phone: "0555" }), driver("b", "Badr", { branch: "Tabuk" })], [trip({ id: "t", driverId: "b" })], TODAY, "en");
  assert.deepEqual(filterDrivers(list, "tab", "").map((d) => d.id), ["b"]);
  assert.deepEqual(filterDrivers(list, "0555", "").map((d) => d.id), ["a"]);
  assert.deepEqual(filterDrivers(list, "", "onTrip").map((d) => d.id), ["b"]);
  assert.deepEqual(filterDrivers(list, "", "available").map((d) => d.id), ["a"]);
});

test("a phone is found in the local or international form", () => {
  const drivers = summarizeDrivers([driver("a", "Ahmad", { phone: "+966501234567" }), driver("b", "Badr", { phone: null })], [], TODAY, "en");
  for (const query of ["0501234567", "+966 50 123 4567", "٠٥٠١٢٣٤٥٦٧"]) assert.deepEqual(filterDrivers(drivers, query, "").map((item) => item.id), ["a"], query);
  assert.deepEqual(filterDrivers(drivers, "0559", ""), []);
});
