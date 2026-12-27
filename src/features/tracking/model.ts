import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { TRACKING_CONFIG } from "./config";
import { DEVICE_STATUSES, LOCATION_ERRORS, type DeviceHealth, type DeviceStatus, type TrackingPoint } from "./engine";
import { isInServiceRegion } from "./geo";

/**
 * Validation of what a device sends. Anything malformed is rejected; points
 * outside the service region (Saudi Arabia, plus Egypt for testing), too old, or in the future are dropped (and counted),
 * so the region scope is enforced on the server before storage.
 */

export type ReportPayload = Readonly<{ points: TrackingPoint[]; status: DeviceStatus | null; health: DeviceHealth | null; dropped: number }>;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function isDeviceStatus(value: unknown): value is DeviceStatus {
  return typeof value === "string" && DEVICE_STATUSES.some((status) => status === value);
}

function optionalNumber(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (!finite(value) || value < min || value > max) return undefined;
  return value;
}

/** Like `optionalNumber` from 0, but a value above `max` is kept at `max`: refusing it would lose every point sent with it. */
function capped(value: unknown, max: number): number | null | undefined {
  return optionalNumber(finite(value) ? Math.min(value, max) : value, 0, max);
}

/** Degrees from north in [0, 360) to one decimal: phones round 359.95 and up to 360, which is north again. */
function parseHeading(value: unknown): number | null | undefined {
  const heading = optionalNumber(value, 0, 360);
  return typeof heading === "number" ? (Math.round(heading * 10) / 10) % 360 : heading;
}

/** Heartbeat: absent (older clients) → null; present but malformed → undefined. */
function parseHealth(value: unknown): DeviceHealth | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;
  const h = value as Record<string, unknown>;
  const fixAgeMs = capped(h.fixAgeMs, TRACKING_CONFIG.maxPointAgeMs);
  const fixAccuracyM = capped(h.fixAccuracyM, 100_000);
  const error = h.error ?? null;
  const failedAttempts = h.failedAttempts;
  if (fixAgeMs === undefined || fixAccuracyM === undefined) return undefined;
  if (error !== null && !LOCATION_ERRORS.some((kind) => kind === error)) return undefined;
  if (!Number.isInteger(failedAttempts) || (failedAttempts as number) < 0 || (failedAttempts as number) > 10_000) return undefined;
  return {
    fixAgeMs: fixAgeMs === null ? null : Math.trunc(fixAgeMs),
    fixAccuracyM: fixAccuracyM === null ? null : Math.round(fixAccuracyM * 10) / 10,
    error: error as DeviceHealth["error"],
    failedAttempts: failedAttempts as number,
  };
}

/** Returns null when the payload is malformed (wrong shape or too many points). */
export function parseReportPayload(body: unknown, now: number, maxAgeMs: number = TRACKING_CONFIG.maxPointAgeMs): ReportPayload | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const rawPoints = record.points ?? [];
  if (!Array.isArray(rawPoints) || rawPoints.length > TRACKING_CONFIG.maxPointsPerBatch) return null;
  const status = record.status ?? null;
  if (status !== null && !isDeviceStatus(status)) return null;
  const health = parseHealth(record.health);
  if (health === undefined) return null;

  const points: TrackingPoint[] = [];
  let dropped = 0;
  for (const raw of rawPoints) {
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Record<string, unknown>;
    if (!finite(p.lat) || !finite(p.lng) || !finite(p.recordedAt)) return null;
    const accuracyM = capped(p.accuracyM, 100_000);
    // An impossible speed is a sensor fault: unknown.
    const speedMps = finite(p.speedMps) && p.speedMps > 120 ? null : optionalNumber(p.speedMps, 0, 120);
    const headingDeg = parseHeading(p.headingDeg);
    if (accuracyM === undefined || speedMps === undefined || headingDeg === undefined) return null;
    const recordedAt = Math.trunc(p.recordedAt);
    const tooOld = recordedAt < now - maxAgeMs;
    const future = recordedAt > now + TRACKING_CONFIG.maxFutureSkewMs;
    const point = { lat: round6(p.lat), lng: round6(p.lng), accuracyM, speedMps, headingDeg, recordedAt };
    if (tooOld || future || !isInServiceRegion(point)) {
      dropped += 1;
      continue;
    }
    points.push(point);
  }
  return { points, status, health, dropped };
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Geofence input from the Admin zone editor. */
export type ZoneInput = Readonly<{ type: "branch" | "center"; id: string; geofence: { lat: number; lng: number; radiusM: number } | null }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Empty latitude, longitude and radius clears the geofence. */
export function parseZoneInput(input: { type: string; id: string; lat: string; lng: string; radius: string }): ZoneInput | null {
  if ((input.type !== "branch" && input.type !== "center") || !isUuid(input.id)) return null;
  const [lat, lng, radius] = [input.lat.trim(), input.lng.trim(), input.radius.trim()];
  if (!lat && !lng && !radius) return { type: input.type, id: input.id, geofence: null };
  const latitude = Number(lat);
  const longitude = Number(lng);
  const radiusM = Number(radius);
  if (!lat || !lng || !radius || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isInteger(radiusM)) return null;
  if (radiusM < 50 || radiusM > 5000 || !isInServiceRegion({ lat: latitude, lng: longitude })) return null;
  return { type: input.type, id: input.id, geofence: { lat: round6(latitude), lng: round6(longitude), radiusM } };
}

/**
 * Today's Riyadh calendar day as [start, end) ISO instants. A trip counts for
 * today when it overlaps the day: started before the day ends and either
 * still open or ended after the day began (ended trips included).
 */
export function todayWindow(now: number): { start: string; end: string } {
  const start = riyadhDayStart(riyadhDateKey(now)) ?? now;
  return { start: new Date(start).toISOString(), end: new Date(start + 24 * 60 * 60_000).toISOString() };
}
