import { SERVICE_REGIONS } from "./config";

export type LatLng = Readonly<{ lat: number; lng: number }>;

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** True inside Saudi Arabia or a region allowed for testing (see `SERVICE_REGIONS`). */
export function isInServiceRegion(point: LatLng): boolean {
  return SERVICE_REGIONS.some((box) => point.lat >= box.minLat && point.lat <= box.maxLat
    && point.lng >= box.minLng && point.lng <= box.maxLng);
}

/** Great-circle distance in metres. */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function initialBearing(a: LatLng, b: LatLng): number {
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const Δλ = toRad(b.lng - a.lng);
  return Math.atan2(Math.sin(Δλ) * Math.cos(φ2), Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ));
}

/**
 * Shortest distance in metres from `point` to the great-circle segment
 * `start`–`end` (cross-track distance, clamped to the segment ends).
 */
export function distanceToSegmentM(point: LatLng, start: LatLng, end: LatLng): number {
  const segment = distanceM(start, end);
  if (segment < 1) return distanceM(point, start);
  const δ13 = distanceM(start, point) / EARTH_RADIUS_M;
  const θ13 = initialBearing(start, point);
  const θ12 = initialBearing(start, end);
  const crossTrack = Math.asin(Math.sin(δ13) * Math.sin(θ13 - θ12));
  const alongTrack = Math.acos(Math.min(1, Math.max(-1, Math.cos(δ13) / Math.cos(crossTrack)))) * EARTH_RADIUS_M;
  const ahead = Math.cos(θ13 - θ12) >= 0;
  if (!ahead) return distanceM(point, start);
  if (alongTrack > segment) return distanceM(point, end);
  return Math.abs(crossTrack) * EARTH_RADIUS_M;
}

export type TrackSample = LatLng & Readonly<{ accuracyM: number | null; recordedAt: number }>;

/**
 * True when going from `a` to `b` would need an impossible speed, after
 * allowing for both fixes' stated accuracy (a GPS glitch, not movement).
 */
export function isImplausibleJump(a: TrackSample, b: TrackSample, maxSpeedMps: number): boolean {
  const seconds = Math.max(1, (b.recordedAt - a.recordedAt) / 1000);
  const slack = (a.accuracyM ?? 0) + (b.accuracyM ?? 0);
  return Math.max(0, distanceM(a, b) - slack) / seconds > maxSpeedMps;
}

/** Why the track filter dropped a fix. */
export type TrackRejection = "low_accuracy" | "out_of_order" | "jump";

export type TrackDecision<T> = Readonly<{
  /** Fixes to keep, oldest first: none, this fix, or the held fix and this fix. */
  kept: T[];
  rejection: TrackRejection | null;
  /** This fix confirmed the jump held before it: the device really moved. */
  confirmedJump: boolean;
  /** From the last kept fix: distance, speed after allowing for both fixes' accuracy, and time. Null for the first fix. */
  distanceM: number | null;
  speedMps: number | null;
  gapMs: number | null;
}>;

/**
 * Track filter, applied one fix at a time: drops inaccurate fixes and single
 * jumps no vehicle could make. When two fixes in a row agree with each other
 * but not with the track, the device really moved (for example after a gap):
 * both are accepted and the track follows them. It never changes a fix.
 */
export class TrackFilter<T extends TrackSample> {
  private last: T | null = null;
  private held: T | null = null;
  /** The held fix being confirmed, for the decision's metrics. */
  private heldBefore: T | null = null;

  constructor(private readonly maxAccuracyM: number, private readonly maxSpeedMps: number) {}

  /** Decides on one fix and says why. */
  evaluate(point: T): TrackDecision<T> {
    const last = this.last;
    // Measured from the last kept fix, or from the held fix that this one confirms.
    const decide = (kept: T[], rejection: TrackRejection | null, confirmedJump = false): TrackDecision<T> => {
      const from = confirmedJump ? this.heldBefore : last;
      if (from === null) return { kept, rejection, confirmedJump, distanceM: null, speedMps: null, gapMs: null };
      const distance = distanceM(from, point);
      const gapMs = point.recordedAt - from.recordedAt;
      const speedMps = Math.max(0, distance - (from.accuracyM ?? 0) - (point.accuracyM ?? 0)) / Math.max(1, gapMs / 1000);
      return { kept, rejection, confirmedJump, distanceM: distance, speedMps, gapMs };
    };
    if (point.accuracyM !== null && point.accuracyM > this.maxAccuracyM) return decide([], "low_accuracy");
    if (last !== null && point.recordedAt <= last.recordedAt) return decide([], "out_of_order");
    if (last === null || !isImplausibleJump(last, point, this.maxSpeedMps)) {
      this.last = point;
      this.held = null;
      return decide([point], null);
    }
    const held = this.held;
    if (held !== null && point.recordedAt > held.recordedAt && !isImplausibleJump(held, point, this.maxSpeedMps)) {
      this.last = point;
      this.held = null;
      this.heldBefore = held;
      return decide([held, point], null, true);
    }
    this.held = point;
    return decide([], "jump");
  }

  /** Returns the fixes to keep, oldest first. */
  accept(point: T): T[] {
    return this.evaluate(point).kept;
  }
}

/** Filters a recorded track (oldest first) with {@link TrackFilter}. Returns a new array; the input is not changed. */
export function cleanTrack<T extends TrackSample>(points: readonly T[], maxAccuracyM: number, maxSpeedMps: number): T[] {
  const filter = new TrackFilter<T>(maxAccuracyM, maxSpeedMps);
  return points.flatMap((point) => filter.accept(point));
}

export type TrackStats = Readonly<{
  total: number;
  kept: number;
  lowAccuracy: number;
  jumps: number;
  outOfOrder: number;
  /** Jumps later confirmed by the next fix (counted in `kept`, not in `jumps`). */
  confirmedJumps: number;
  /** Longest time between two kept fixes. */
  maxGapMs: number | null;
}>;

/** Filters a recorded track and counts what was dropped and why (for diagnostics). */
export function cleanTrackWithStats<T extends TrackSample>(points: readonly T[], maxAccuracyM: number, maxSpeedMps: number): { path: T[]; stats: TrackStats } {
  const filter = new TrackFilter<T>(maxAccuracyM, maxSpeedMps);
  const path: T[] = [];
  let lowAccuracy = 0;
  let jumps = 0;
  let outOfOrder = 0;
  let confirmedJumps = 0;
  for (const point of points) {
    const decision = filter.evaluate(point);
    if (decision.rejection === "low_accuracy") lowAccuracy += 1;
    else if (decision.rejection === "out_of_order") outOfOrder += 1;
    else if (decision.rejection === "jump") jumps += 1;
    if (decision.confirmedJump) {
      jumps -= 1;
      confirmedJumps += 1;
    }
    path.push(...decision.kept);
  }
  let maxGapMs: number | null = null;
  for (let i = 1; i < path.length; i += 1) maxGapMs = Math.max(maxGapMs ?? 0, path[i].recordedAt - path[i - 1].recordedAt);
  return { path, stats: { total: points.length, kept: path.length, lowAccuracy, jumps, outOfOrder, confirmedJumps, maxGapMs } };
}
