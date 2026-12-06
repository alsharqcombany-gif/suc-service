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
