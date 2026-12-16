import { test } from "node:test";
import assert from "node:assert/strict";
import { earliestHistoryMonth, groupTripsByDay, pathDistanceM, resolveHistoryMonth, routeRetention, type HistoryTrip } from "./history";

// 2026-12-07 12:00 Asia/Riyadh.
const now = Date.parse("2026-12-07T09:00:00Z");

test("month window is the Asia/Riyadh calendar month", () => {
  const month = resolveHistoryMonth("2026-11", now);
  assert.equal(month.key, "2026-11");
  assert.equal(new Date(month.start).toISOString(), "2026-10-31T21:00:00.000Z");
  assert.equal(new Date(month.end).toISOString(), "2026-11-30T21:00:00.000Z");
  assert.equal(month.previous, "2026-10");
  assert.equal(month.next, "2026-12");
});

test("current month has no next; invalid or future months fall back to the current one", () => {
  const current = resolveHistoryMonth(undefined, now);
  assert.equal(current.key, "2026-12");
  assert.equal(current.next, null);
  assert.equal(resolveHistoryMonth("2027-01", now).key, "2026-12");
  assert.equal(resolveHistoryMonth("2026-13", now).key, "2026-12");
  assert.equal(resolveHistoryMonth("garbage", now).key, "2026-12");
  assert.equal(resolveHistoryMonth(["2026-11"], now).key, "2026-12");
});

test("trips stay listed for 24 months; navigation stops there", () => {
  assert.equal(earliestHistoryMonth(now), "2025-01");
  const earliest = resolveHistoryMonth("2025-01", now);
  assert.equal(earliest.key, "2025-01");
  assert.equal(earliest.previous, null);
  assert.equal(resolveHistoryMonth("2026-09", now).key, "2026-09");
  assert.equal(resolveHistoryMonth("2024-12", now).key, "2026-12");
});

test("GPS route retention: expired, partial and kept trips", () => {
  const day = 24 * 60 * 60_000;
  const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
  assert.equal(routeRetention(at(40), at(39.9), 30, now), "expired");
  assert.equal(routeRetention(at(30.1), at(29.9), 30, now), "partial");
  assert.equal(routeRetention(at(29), at(28.9), 30, now), "kept");
  assert.equal(routeRetention(at(40), null, 30, now), "partial", "an open trip is never fully expired");
});

test("year boundaries", () => {
  const january = resolveHistoryMonth("2027-01", Date.parse("2027-01-15T09:00:00Z"));
  assert.equal(january.previous, "2026-12");
  assert.equal(new Date(january.start).toISOString(), "2026-12-31T21:00:00.000Z");
  assert.equal(new Date(january.end).toISOString(), "2027-01-31T21:00:00.000Z");
});

test("distance is measured along recorded points only", () => {
  assert.equal(pathDistanceM([]), null);
  assert.equal(pathDistanceM([{ lat: 24, lng: 46 }]), null);
  const d = pathDistanceM([{ lat: 24, lng: 46 }, { lat: 24.01, lng: 46 }, { lat: 24.02, lng: 46 }]);
  assert.ok(d !== null && Math.abs(d - 2224) < 5, `got ${d}`);
});

test("trips are grouped by Riyadh day, newest first, each trip separate", () => {
  const trip = (id: string, startedAt: string): HistoryTrip => ({ id, number: null, origin: null, destination: null, startedAt, endedAt: null, distanceM: null, pointCount: 0, routeExpired: false, purpose: null, purposeNote: null });
  const days = groupTripsByDay([
    trip("a", "2026-12-05T06:00:00Z"),
    trip("b", "2026-12-05T22:30:00Z"), // 01:30 on Dec 6 in Riyadh
    trip("c", "2026-12-05T10:00:00Z"),
    trip("d", "2026-12-06T08:00:00Z"),
  ]);
  assert.deepEqual(days.map((day) => [day.key, day.trips.map((t) => t.id)]), [
    ["2026-12-06", ["d", "b"]],
    ["2026-12-05", ["c", "a"]],
  ]);
});
