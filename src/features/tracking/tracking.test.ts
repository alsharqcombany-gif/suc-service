import { test } from "node:test";
import assert from "node:assert/strict";
import { TRACKING_CONFIG } from "./config";
import { initialState, liveStatus, processReport, zoneKey, type EngineState, type TrackingPoint, type Zone } from "./engine";
import { distanceM, distanceToSegmentM, isInServiceRegion } from "./geo";
import { parseReportPayload, parseZoneInput, todayWindow } from "./model";

const RIYADH = { lat: 24.7136, lng: 46.6753 };
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 6, 8, 0, 0);

/** A point `northM` metres north and `eastM` metres east of Riyadh. */
function at(minutes: number, northM = 0, eastM = 0, accuracyM: number | null = 10): TrackingPoint {
  const lat = RIYADH.lat + northM / 111_320;
  const lng = RIYADH.lng + eastM / (111_320 * Math.cos((RIYADH.lat * Math.PI) / 180));
  return { lat, lng, accuracyM, speedMps: null, headingDeg: null, recordedAt: T0 + minutes * MIN };
}

function run(state: EngineState, points: TrackingPoint[], options: { status?: "active" | "paused" | "denied" | "gps_off" | "signal_lost" | "ended"; zones?: Zone[]; route?: { tripId: string; start: { lat: number; lng: number }; end: { lat: number; lng: number } } } = {}) {
  const receivedAt = points.length ? points[points.length - 1].recordedAt : T0;
  return processReport(state, { points, status: options.status ?? null, receivedAt }, { zones: options.zones ?? [], route: options.route ?? null });
}

const kinds = (events: { kind: string }[]) => events.map((event) => event.kind);

test("geometry: distances and Saudi bounds", () => {
  assert.ok(Math.abs(distanceM(RIYADH, { lat: RIYADH.lat + 1 / 111.32 * 1, lng: RIYADH.lng }) - 1000) < 15);
  const start = { lat: 24.7, lng: 46.6 };
  const end = { lat: 24.7, lng: 46.8 };
  assert.ok(distanceToSegmentM({ lat: 24.7, lng: 46.7 }, start, end) < 5);
  const north2km = { lat: 24.7 + 2 / 111.32, lng: 46.7 };
  assert.ok(Math.abs(distanceToSegmentM(north2km, start, end) - 2000) < 30);
  // Beyond the segment end the distance is to the end point.
  assert.ok(Math.abs(distanceToSegmentM({ lat: 24.7, lng: 46.9 }, start, end) - distanceM({ lat: 24.7, lng: 46.9 }, end)) < 1);
  assert.equal(isInServiceRegion(RIYADH), true);
  assert.equal(isInServiceRegion({ lat: 30.0444, lng: 31.2357 }), true); // Cairo: Egypt is allowed for testing
  assert.equal(isInServiceRegion({ lat: 33.8886, lng: 35.4955 }), false); // Beirut
  assert.equal(isInServiceRegion({ lat: 51.5072, lng: -0.1276 }), false); // London
});

test("detects a stop after 5 minutes within 50 m and reports its duration when moving on", () => {
  let { state, events } = run(initialState(T0), [at(0), at(2, 10), at(4, 20)]);
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
  ({ state, events } = run(state, [at(5, 15), at(9, 5)]));
  assert.deepEqual(kinds(events), ["stop_started"]);
  assert.equal(events[0].at, T0);
  assert.equal(liveStatus(state, T0 + 9 * MIN).stopDurationS, 9 * 60);
  ({ state, events } = run(state, [at(12, 500)]));
  assert.deepEqual(kinds(events), ["stop_ended"]);
  assert.equal(events[0].durationS, 9 * 60);
  assert.equal(state.stopStartedAt, null);
});

test("does not count movement or a short pause as a stop", () => {
  const { events } = run(initialState(T0), [at(0), at(1, 200), at(2, 400), at(3, 410), at(4, 600)]);
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
});

test("raises one long-stop event after 30 minutes", () => {
  const points = Array.from({ length: 34 }, (_, minute) => at(minute, minute % 2 ? 5 : 0));
  const { events } = run(initialState(T0), points);
  assert.deepEqual(kinds(events), ["tracking_resumed", "stop_started", "long_stop"]);
  assert.equal(events[2].durationS, TRACKING_CONFIG.longStopMs / 1000);
});

test("ignores inaccurate fixes for detection", () => {
  const { events, state } = run(initialState(T0), [at(0), at(1, 5000, 0, 900)]);
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
  assert.equal(state.last?.recordedAt, T0);
});

test("geofence enter and exit with a jitter margin", () => {
  const zone: Zone = { type: "branch", id: "4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f", name: "الرياض", lat: RIYADH.lat, lng: RIYADH.lng, radiusM: 200 };
  let { state, events } = run(initialState(T0), [at(0, 1000)], { zones: [zone] });
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
  ({ state, events } = run(state, [at(1, 150)], { zones: [zone] }));
  assert.deepEqual(kinds(events), ["geofence_enter"]);
  assert.equal(events[0].zone?.name, "الرياض");
  assert.deepEqual(state.insideZones, [zoneKey(zone)]);
  ({ state, events } = run(state, [at(2, 215)], { zones: [zone] })); // inside the 25 m margin
  assert.deepEqual(kinds(events), []);
  ({ state, events } = run(state, [at(3, 400)], { zones: [zone] }));
  assert.deepEqual(kinds(events), ["geofence_exit"]);
  // A removed zone is dropped without an exit event.
  ({ state } = run(state, [at(4, 100)], { zones: [zone] }));
  ({ state, events } = run(state, [at(5, 100)], { zones: [] }));
  assert.deepEqual(kinds(events), []);
  assert.deepEqual(state.insideZones, []);
});

test("route deviation beyond 1 km and resume within 800 m", () => {
  const route = { tripId: "trip-1", start: RIYADH, end: { lat: RIYADH.lat, lng: RIYADH.lng + 0.5 } };
  let { state, events } = run(initialState(T0), [at(0, 0, 1000), at(1, 900, 3000)], { route });
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
  ({ state, events } = run(state, [at(2, 1500, 5000)], { route }));
  assert.deepEqual(kinds(events), ["route_deviation"]);
  assert.ok((events[0].distanceM ?? 0) > 1000);
  assert.equal(events[0].tripId, "trip-1");
  ({ state, events } = run(state, [at(3, 900, 7000)], { route })); // between 800 m and 1 km: still deviated
  assert.deepEqual(kinds(events), []);
  ({ state, events } = run(state, [at(4, 300, 9000)], { route }));
  assert.deepEqual(kinds(events), ["route_resumed"]);
  // Without a route the flag is cleared.
  ({ state } = run(state, [at(5, 5000, 9000)], { route }));
  assert.equal(state.deviated, true);
  ({ state } = run(state, [at(6, 5000, 9100)]));
  assert.equal(state.deviated, false);
});

/** A heartbeat at `minutes`, with the last valid fix `fixAgoMin` minutes earlier. */
function beat(state: EngineState, minutes: number, fixAgoMin: number | null, failedAttempts = 0, error: "timeout" | "unavailable" | "low_accuracy" | null = null, status: "active" | "signal_lost" | null = null) {
  return processReport(state, {
    points: [],
    status,
    receivedAt: T0 + minutes * MIN,
    health: { fixAgeMs: fixAgoMin === null ? null : fixAgoMin * MIN, fixAccuracyM: 12, error, failedAttempts },
  }, { zones: [], route: null });
}

test("signal: a still device with valid fixes is stationary, never signal lost", () => {
  let { state, events } = run(initialState(T0), [at(0)]);
  // No new point for 20 minutes (unchanged coordinates), heartbeats report fresh fixes.
  for (let minute = 1; minute <= 20; minute += 1) {
    ({ state, events } = beat(state, minute, 0));
    assert.ok(!kinds(events).includes("signal_lost"), `minute ${minute}`);
  }
  assert.equal(state.status, "active");
  assert.equal(state.lastFixAt, T0 + 20 * MIN, "last valid fix is tracked apart from the last point");
  assert.equal(state.last?.recordedAt, T0, "the last coordinate change is unchanged");
  assert.equal(state.lastMovedAt, T0);
  assert.notEqual(state.stopStartedAt, null, "the heartbeat keeps the stop running");
  assert.equal(liveStatus(state, T0 + 20 * MIN).status, "stationary");
});

test("signal: lost only with failed attempts over time, once, and restored by a valid fix", () => {
  let { state, events } = run(initialState(T0), [at(0)]);
  // Quiet for 10 minutes without failures: not evidence.
  ({ state, events } = beat(state, 10, 10, 0));
  assert.deepEqual(kinds(events), []);
  // Position unavailable, but too few attempts yet.
  ({ state, events } = beat(state, 11, 11, 2, "unavailable"));
  assert.deepEqual(kinds(events), []);
  ({ state, events } = beat(state, 12, 12, 3, "unavailable"));
  assert.deepEqual(kinds(events), ["signal_lost"]);
  assert.equal(state.status, "signal_lost");
  // Repeated heartbeats and a repeated device report raise no duplicate alert.
  ({ state, events } = beat(state, 13, 13, 4, "unavailable"));
  assert.deepEqual(kinds(events), []);
  ({ state, events } = run(state, [], { status: "signal_lost" }));
  assert.deepEqual(kinds(events), []);
  // A device "active" contradicted by its own heartbeat is ignored (no flapping).
  ({ state, events } = beat(state, 14, 14, 5, "unavailable", "active"));
  assert.deepEqual(kinds(events), []);
  assert.equal(state.status, "signal_lost");
  // Valid fixes resume: restored automatically.
  ({ state, events } = run(state, [at(15, 900)]));
  assert.deepEqual(kinds(events), ["signal_restored"]);
  assert.equal(state.status, "active");
});

test("signal: timeouts alone need longer than explicit failures", () => {
  let { state, events } = run(initialState(T0), [at(0)]);
  ({ state, events } = beat(state, 3, 3, 4, "timeout"));
  assert.deepEqual(kinds(events), [], "3 minutes of timeouts is not clear evidence");
  ({ state, events } = beat(state, 6, 6, 8, "timeout"));
  assert.deepEqual(kinds(events), ["signal_lost"]);
  // Restored by the heartbeat alone once a fresh valid fix is reported.
  ({ state, events } = beat(state, 7, 0, 0));
  assert.deepEqual(kinds(events), ["signal_restored"]);
});

test("signal: the device report and a gap between points", () => {
  let { state, events } = run(initialState(T0), [at(0), at(1, 300)]);
  // A gap in points alone (still device, older client) is not a lost signal.
  ({ state, events } = run(state, [at(9, 600)]));
  assert.deepEqual(kinds(events), []);
  ({ state, events } = run(state, [], { status: "signal_lost" }));
  assert.deepEqual(kinds(events), ["signal_lost"]);
  assert.equal(state.status, "signal_lost");
  ({ state, events } = run(state, [at(12, 900)]));
  assert.deepEqual(kinds(events), ["signal_restored"]);
  assert.equal(state.status, "active");
});

test("live status: no heartbeat means a lost connection, not a lost GPS signal", () => {
  const { state } = run(initialState(T0), [at(0)]);
  assert.equal(liveStatus(state, T0 + 2 * MIN).status, "active");
  const silent = liveStatus(state, T0 + 4 * MIN);
  assert.equal(silent.status, "connection_lost");
  assert.equal(silent.signalLost, false);
  const paused = run(state, [], { status: "paused" }).state;
  assert.equal(liveStatus(paused, T0 + 60 * MIN).status, "paused", "an explained gap stays explained");
});

test("paused, denied, and GPS-off gaps are not signal loss", () => {
  let { state, events } = run(initialState(T0), [at(0)]);
  ({ state, events } = run(state, [], { status: "paused" }));
  assert.deepEqual(kinds(events), ["tracking_paused"]);
  ({ state, events } = run(state, [at(30, 10)]));
  assert.deepEqual(kinds(events), ["tracking_resumed"]);
  ({ state, events } = run(state, [], { status: "denied" }));
  assert.deepEqual(kinds(events), ["permission_denied"]);
  ({ state, events } = run(state, [], { status: "gps_off" }));
  assert.deepEqual(kinds(events), ["gps_off"]);
  ({ state, events } = run(state, [], { status: "gps_off" }));
  assert.deepEqual(kinds(events), [], "a repeated status is not a new event");
});

test("ignores replayed or out-of-order points", () => {
  let { state } = run(initialState(T0), [at(0), at(5, 1000)]);
  const before = state;
  ({ state } = run(state, [at(3, 9999)]));
  assert.equal(state.last?.recordedAt, before.last?.recordedAt);
});

test("payload: drops out-of-region (not Saudi or the Egypt test region), stale and future points; rejects malformed input", () => {
  const now = T0;
  const ok = { lat: RIYADH.lat, lng: RIYADH.lng, accuracyM: 8, recordedAt: now - MIN };
  const parsed = parseReportPayload({
    status: "active",
    points: [ok, { ...ok, lat: 33.89, lng: 35.5 }, { ...ok, recordedAt: now - 25 * 60 * MIN }, { ...ok, recordedAt: now + 10 * MIN }],
  }, now);
  assert.ok(parsed);
  assert.equal(parsed.points.length, 1);
  assert.equal(parsed.dropped, 3);
  assert.equal(parseReportPayload({ points: [{ ...ok, lat: "24" }] }, now), null);
  assert.equal(parseReportPayload({ status: "flying" }, now), null);
  assert.equal(parseReportPayload({ points: Array.from({ length: TRACKING_CONFIG.maxPointsPerBatch + 1 }, () => ok) }, now), null);
  assert.equal(parseReportPayload({ points: [{ ...ok, speedMps: -1 }] }, now), null);
  assert.deepEqual(parseReportPayload({ status: "paused" }, now), { points: [], status: "paused", health: null, dropped: 0 });
  assert.deepEqual(
    parseReportPayload({ health: { fixAgeMs: 4200.7, fixAccuracyM: 12.34, error: "timeout", failedAttempts: 2 } }, now)?.health,
    { fixAgeMs: 4200, fixAccuracyM: 12.3, error: "timeout", failedAttempts: 2 },
  );
  assert.equal(parseReportPayload({ health: { fixAgeMs: -1, fixAccuracyM: null, error: null, failedAttempts: 0 } }, now), null);
  assert.equal(parseReportPayload({ health: { fixAgeMs: null, fixAccuracyM: null, error: "lost", failedAttempts: 0 } }, now), null);
  assert.equal(parseReportPayload({ health: { fixAgeMs: null, fixAccuracyM: null, error: null, failedAttempts: 1.5 } }, now), null);
});

test("zone input: in-region coordinates and 50–5000 m radius, or all empty to clear", () => {
  const id = "4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f";
  assert.deepEqual(parseZoneInput({ type: "branch", id, lat: "24.7136", lng: "46.6753", radius: "300" }), { type: "branch", id, geofence: { lat: 24.7136, lng: 46.6753, radiusM: 300 } });
  assert.deepEqual(parseZoneInput({ type: "center", id, lat: "", lng: " ", radius: "" }), { type: "center", id, geofence: null });
  assert.equal(parseZoneInput({ type: "branch", id, lat: "33.89", lng: "35.5", radius: "300" }), null);
  assert.equal(parseZoneInput({ type: "branch", id, lat: "24.7", lng: "46.6", radius: "20" }), null);
  assert.equal(parseZoneInput({ type: "branch", id, lat: "24.7", lng: "", radius: "300" }), null);
  assert.equal(parseZoneInput({ type: "vehicle", id, lat: "24.7", lng: "46.6", radius: "300" }), null);
});

test("today window follows the Riyadh calendar day", () => {
  // 2026-12-06 23:30 Riyadh = 20:30 UTC.
  assert.deepEqual(todayWindow(Date.UTC(2026, 11, 6, 20, 30)), { start: "2026-12-05T21:00:00.000Z", end: "2026-12-06T21:00:00.000Z" });
  // 2026-12-07 00:10 Riyadh = 2026-12-06 21:10 UTC: already the next day.
  assert.deepEqual(todayWindow(Date.UTC(2026, 11, 6, 21, 10)), { start: "2026-12-06T21:00:00.000Z", end: "2026-12-07T21:00:00.000Z" });
});
