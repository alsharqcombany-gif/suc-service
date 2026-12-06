import { TRACKING_CONFIG } from "./config";
import { distanceM, distanceToSegmentM, type LatLng } from "./geo";

/**
 * Server-side detection engine (pure, no I/O). Given the stored state of one
 * tracked account, a batch of GPS points and/or a device status, the active
 * geofences and the planned route, it returns the next state and the events
 * detected: stops (start, end with duration, long stop), geofence enter/exit,
 * route deviation/resume, GPS signal lost/restored, and device status changes
 * (permission denied, GPS off, paused, ended).
 *
 * The GPS signal is judged from the device heartbeat (`health`): the age of
 * the last valid fix and the failed fix attempts since. The time of the last
 * valid fix is kept apart from the time of the last movement, so a device
 * that stands still (unchanged coordinates, no new points) is stationary, not
 * a lost signal; a device that stops reporting altogether has lost its
 * connection (see `liveStatus`).
 */

export const DEVICE_STATUSES = ["active", "paused", "denied", "gps_off", "signal_lost", "unsupported", "ended"] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export type TrackingPoint = Readonly<{
  lat: number;
  lng: number;
  accuracyM: number | null;
  speedMps: number | null;
  headingDeg: number | null;
  /** Epoch milliseconds, from the device. */
  recordedAt: number;
}>;

/** Why a fix attempt failed: browser timeout, position unavailable, or a fix less accurate than `maxValidFixAccuracyM`. */
export const LOCATION_ERRORS = ["timeout", "unavailable", "low_accuracy"] as const;
export type LocationError = (typeof LOCATION_ERRORS)[number];

/** Device heartbeat: sent every flush, even when no new point is due. */
export type DeviceHealth = Readonly<{
  /** Milliseconds since the last valid fix, measured on the device (no clock skew); null before the first fix. */
  fixAgeMs: number | null;
  fixAccuracyM: number | null;
  /** Latest failure, if any, since the last valid fix. */
  error: LocationError | null;
  /** Consecutive failed fix attempts since the last valid fix. */
  failedAttempts: number;
}>;

export type Zone = Readonly<{ type: "branch" | "center"; id: string; name: string; lat: number; lng: number; radiusM: number }>;
export type PlannedRoute = Readonly<{ tripId: string; start: LatLng; end: LatLng }>;

export type EngineState = Readonly<{
  status: DeviceStatus;
  statusAt: number;
  last: Readonly<{ lat: number; lng: number; accuracyM: number | null; recordedAt: number }> | null;
  /** Last report of any kind (points or heartbeat): the connection is alive. */
  lastSeenAt: number | null;
  /** Last valid GPS fix, whether or not the coordinates changed. */
  lastFixAt: number | null;
  lastFixAccuracyM: number | null;
  /** Last time the coordinates moved beyond the stop radius. */
  lastMovedAt: number | null;
  lastError: Readonly<{ kind: LocationError; at: number }> | null;
  failedAttempts: number;
  anchor: Readonly<{ lat: number; lng: number; startedAt: number; lastAt: number }> | null;
  stopStartedAt: number | null;
  longStopAlerted: boolean;
  insideZones: readonly string[];
  deviated: boolean;
}>;

export const EVENT_KINDS = [
  "stop_started", "stop_ended", "long_stop",
  "geofence_enter", "geofence_exit",
  "route_deviation", "route_resumed",
  "signal_lost", "signal_restored",
  "permission_denied", "gps_off", "tracking_paused", "tracking_resumed", "tracking_ended",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export type TrackingEvent = Readonly<{
  kind: EventKind;
  at: number;
  lat: number | null;
  lng: number | null;
  zone: Readonly<{ type: Zone["type"]; id: string; name: string }> | null;
  durationS: number | null;
  distanceM: number | null;
  tripId: string | null;
}>;

export function initialState(now: number): EngineState {
  return {
    status: "ended",
    statusAt: now,
    last: null,
    lastSeenAt: null,
    lastFixAt: null,
    lastFixAccuracyM: null,
    lastMovedAt: null,
    lastError: null,
    failedAttempts: 0,
    anchor: null,
    stopStartedAt: null,
    longStopAlerted: false,
    insideZones: [],
    deviated: false,
  };
}

export function zoneKey(zone: Pick<Zone, "type" | "id">): string {
  return `${zone.type}:${zone.id}`;
}

const STATUS_EVENT: Partial<Record<DeviceStatus, EventKind>> = {
  denied: "permission_denied",
  gps_off: "gps_off",
  paused: "tracking_paused",
  ended: "tracking_ended",
  signal_lost: "signal_lost",
  unsupported: "tracking_ended",
};

type Input = Readonly<{ points: readonly TrackingPoint[]; status: DeviceStatus | null; receivedAt: number; health?: DeviceHealth | null }>;

/** Clear evidence that valid fixes stopped: enough failed attempts and no valid fix for long enough. */
export function signalEvidence(fixAgeMs: number, failedAttempts: number, error: LocationError | null): boolean {
  const cfg = TRACKING_CONFIG;
  if (failedAttempts < cfg.minFailedFixAttempts) return false;
  // Timeouts alone are weak evidence (a still device may get no new fix), so they need longer.
  const limit = error === "unavailable" || error === "low_accuracy" ? cfg.deviceSignalLostMs : cfg.serverSignalLostMs;
  return fixAgeMs > limit;
}
type Context = Readonly<{ zones: readonly Zone[]; route: PlannedRoute | null }>;

export function processReport(previous: EngineState, input: Input, context: Context): { state: EngineState; events: TrackingEvent[] } {
  const cfg = TRACKING_CONFIG;
  const events: TrackingEvent[] = [];
  const tripId = context.route?.tripId ?? null;
  const event = (kind: EventKind, at: number, fields: Partial<Omit<TrackingEvent, "kind" | "at">> = {}) => {
    events.push({ kind, at, lat: null, lng: null, zone: null, durationS: null, distanceM: null, tripId, ...fields });
  };
  const seconds = (ms: number) => Math.max(0, Math.round(ms / 1000));
  const health = input.health ?? null;

  let status = previous.status;
  let statusAt = previous.statusAt;
  let last = previous.last;
  let lastFixAt = previous.lastFixAt;
  let lastFixAccuracyM = previous.lastFixAccuracyM;
  let lastMovedAt = previous.lastMovedAt;
  let lastError = previous.lastError;
  let failedAttempts = previous.failedAttempts;
  let anchor = previous.anchor;
  let stopStartedAt = previous.stopStartedAt;
  let longStopAlerted = previous.longStopAlerted;
  const zonesByKey = new Map(context.zones.map((zone) => [zoneKey(zone), zone]));
  // Zones that no longer exist (or lost their geofence) are dropped silently.
  const inside = new Set(previous.insideZones.filter((key) => zonesByKey.has(key)));
  let deviated = context.route ? previous.deviated : false;

  /** Starts the stop, and raises the long-stop event, once the anchor has been held long enough. */
  const checkStop = (at: number) => {
    if (anchor === null) return;
    if (stopStartedAt === null && at - anchor.startedAt >= cfg.stopMinDurationMs) {
      stopStartedAt = anchor.startedAt;
      longStopAlerted = false;
      event("stop_started", anchor.startedAt, { lat: anchor.lat, lng: anchor.lng });
    }
    if (stopStartedAt !== null && !longStopAlerted && at - stopStartedAt >= cfg.longStopMs) {
      longStopAlerted = true;
      event("long_stop", at, { lat: anchor.lat, lng: anchor.lng, durationS: seconds(at - stopStartedAt) });
    }
  };

  const fresh = [...input.points]
    .filter((point) => last === null || point.recordedAt > last.recordedAt)
    .sort((a, b) => a.recordedAt - b.recordedAt);

  for (const point of fresh) {
    const validFix = point.accuracyM === null || point.accuracyM <= cfg.maxValidFixAccuracyM;
    if (!validFix) continue;
    // Without a heartbeat (older clients) the points are the only fix evidence.
    if (!health) {
      const fixAt = Math.min(point.recordedAt, input.receivedAt);
      if (lastFixAt === null || fixAt > lastFixAt) {
        lastFixAt = fixAt;
        lastFixAccuracyM = point.accuracyM;
      }
      failedAttempts = 0;
    }

    // GPS signal: a valid fix ends a lost signal.
    if (status === "signal_lost") {
      event("signal_restored", point.recordedAt, { lat: point.lat, lng: point.lng, durationS: seconds(point.recordedAt - statusAt) });
    } else if (status !== "active") {
      event("tracking_resumed", point.recordedAt, { lat: point.lat, lng: point.lng });
      // Time while paused, denied, or with GPS off was not observed: close any
      // open stop at its last observed point and start stop detection afresh.
      if (stopStartedAt !== null && anchor !== null) {
        event("stop_ended", anchor.lastAt, { lat: anchor.lat, lng: anchor.lng, durationS: seconds(anchor.lastAt - stopStartedAt) });
      }
      stopStartedAt = null;
      longStopAlerted = false;
      anchor = null;
    }
    if (status !== "active") {
      status = "active";
      statusAt = point.recordedAt;
    }

    // Fixes too inaccurate for detection keep the signal alive but move nothing.
    if (point.accuracyM !== null && point.accuracyM > cfg.maxDetectionAccuracyM) continue;

    // Movement, independent of the fix time.
    const movedFrom = anchor ?? last;
    if (movedFrom === null || distanceM(movedFrom, point) > cfg.stopRadiusM) lastMovedAt = point.recordedAt;

    // Stops and stop duration.
    if (anchor === null) {
      anchor = { lat: point.lat, lng: point.lng, startedAt: point.recordedAt, lastAt: point.recordedAt };
    } else if (distanceM(anchor, point) <= cfg.stopRadiusM) {
      anchor = { ...anchor, lastAt: point.recordedAt };
      checkStop(point.recordedAt);
    } else {
      if (stopStartedAt !== null) {
        event("stop_ended", anchor.lastAt, { lat: anchor.lat, lng: anchor.lng, durationS: seconds(anchor.lastAt - stopStartedAt) });
        stopStartedAt = null;
        longStopAlerted = false;
      }
      anchor = { lat: point.lat, lng: point.lng, startedAt: point.recordedAt, lastAt: point.recordedAt };
    }

    // Geofences.
    for (const [key, zone] of zonesByKey) {
      const distance = distanceM(zone, point);
      const zoneRef = { type: zone.type, id: zone.id, name: zone.name };
      if (!inside.has(key) && distance <= zone.radiusM) {
        inside.add(key);
        event("geofence_enter", point.recordedAt, { lat: point.lat, lng: point.lng, zone: zoneRef });
      } else if (inside.has(key) && distance > zone.radiusM + cfg.geofenceExitMarginM) {
        inside.delete(key);
        event("geofence_exit", point.recordedAt, { lat: point.lat, lng: point.lng, zone: zoneRef });
      }
    }

    // Route deviation from the planned start → destination line.
    if (context.route) {
      const offRoute = distanceToSegmentM(point, context.route.start, context.route.end);
      if (!deviated && offRoute > cfg.routeDeviationM) {
        deviated = true;
        event("route_deviation", point.recordedAt, { lat: point.lat, lng: point.lng, distanceM: Math.round(offRoute) });
      } else if (deviated && offRoute <= cfg.routeResumeM) {
        deviated = false;
        event("route_resumed", point.recordedAt, { lat: point.lat, lng: point.lng, distanceM: Math.round(offRoute) });
      }
    }

    last = { lat: point.lat, lng: point.lng, accuracyM: point.accuracyM, recordedAt: point.recordedAt };
  }

  // Heartbeat: fix age and failed attempts as the device sees them now.
  let staleFix = false;
  if (health) {
    if (health.fixAgeMs !== null) {
      const fixAt = input.receivedAt - health.fixAgeMs;
      if (lastFixAt === null || fixAt > lastFixAt) {
        lastFixAt = fixAt;
        lastFixAccuracyM = health.fixAccuracyM;
      }
    }
    failedAttempts = health.failedAttempts;
    if (health.error !== null) lastError = { kind: health.error, at: input.receivedAt };
    const fixAge = lastFixAt === null ? null : input.receivedAt - lastFixAt;
    staleFix = fixAge !== null && signalEvidence(fixAge, failedAttempts, health.error);

    if (status === "active" && staleFix && lastFixAt !== null) {
      event("signal_lost", input.receivedAt, { lat: last?.lat ?? null, lng: last?.lng ?? null, durationS: seconds(input.receivedAt - lastFixAt) });
      status = "signal_lost";
      statusAt = input.receivedAt;
    } else if (status === "signal_lost" && fixAge !== null && fixAge <= cfg.reportIntervalMs * 2 && failedAttempts === 0) {
      event("signal_restored", input.receivedAt, { lat: last?.lat ?? null, lng: last?.lng ?? null, durationS: seconds(input.receivedAt - statusAt) });
      status = "active";
      statusAt = input.receivedAt;
    } else if (status === "active" && fresh.length === 0 && anchor !== null && lastFixAt !== null && lastFixAt > anchor.lastAt) {
      // Still device: valid fixes keep coming but no new point was due, so it
      // has stayed near its last point. The stop keeps running.
      anchor = { ...anchor, lastAt: lastFixAt };
      checkStop(lastFixAt);
    }
  }

  // Device status reported with this batch describes "now". An "active" that
  // the heartbeat itself contradicts is ignored, so the status cannot flap.
  const reported = input.status === "active" && staleFix ? null : input.status;
  if (reported !== null && reported !== status) {
    const kind = reported === "active" ? (status === "signal_lost" ? "signal_restored" : "tracking_resumed") : STATUS_EVENT[reported];
    if (kind) {
      event(kind, input.receivedAt, {
        lat: last?.lat ?? null,
        lng: last?.lng ?? null,
        durationS: kind === "signal_restored" ? seconds(input.receivedAt - statusAt) : null,
      });
    }
    status = reported;
    statusAt = input.receivedAt;
  }

  return {
    state: {
      status,
      statusAt,
      last,
      lastSeenAt: input.receivedAt,
      lastFixAt,
      lastFixAccuracyM,
      lastMovedAt,
      lastError,
      failedAttempts,
      anchor,
      stopStartedAt,
      longStopAlerted,
      insideZones: [...inside].sort(),
      deviated,
    },
    events,
  };
}

/**
 * What the Admin map shows: the device status plus two derived states.
 * `stationary`: tracking works and the device has been within the stop radius
 * for the stop duration. `connection_lost`: an active device stopped sending
 * reports and heartbeats, so nothing is known about its GPS.
 */
export const LIVE_STATUSES = [...DEVICE_STATUSES, "stationary", "connection_lost"] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

export function liveStatus(state: EngineState, now: number): { status: LiveStatus; signalLost: boolean; stopDurationS: number | null } {
  const connectionLost = (state.status === "active" || state.status === "signal_lost")
    && state.lastSeenAt !== null && now - state.lastSeenAt > TRACKING_CONFIG.serverConnectionLostMs;
  const status: LiveStatus = connectionLost ? "connection_lost"
    : state.status === "active" && state.stopStartedAt !== null ? "stationary"
      : state.status;
  return {
    status,
    signalLost: status === "signal_lost",
    stopDurationS: state.stopStartedAt !== null && status === "stationary"
      ? Math.max(0, Math.round((now - state.stopStartedAt) / 1000))
      : null,
  };
}
