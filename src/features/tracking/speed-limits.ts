import type { LatLng } from "./geo";

/**
 * Road speed limits (user decision 2026-12-13: shown as "actual / limit",
 * red with an alert above the tolerance; not a priority yet, and no paid map
 * API now). A provider answers the limit for a position (and, later, a
 * vehicle class); `NO_SPEED_LIMITS` is the one in use, so no limit is shown
 * and no overspeed incident is raised until a map provider is connected.
 */
export type SpeedLimitProvider = Readonly<{
  /** Posted limit in km/h at this position, or null when unknown. */
  limitKmh(position: LatLng, vehicleClass?: string | null): number | null;
}>;

export const NO_SPEED_LIMITS: SpeedLimitProvider = { limitKmh: () => null };

/** The provider in use (swap here when a map provider is connected). */
export const speedLimits: SpeedLimitProvider = NO_SPEED_LIMITS;

export type SpeedVerdict = "unknown" | "ok" | "over" | "critical";

/** Actual speed against the limit: over beyond `toleranceKmh`, critical beyond `criticalOverKmh` above the limit. */
export function speedVerdict(actualKmh: number | null, limitKmh: number | null, toleranceKmh: number, criticalOverKmh: number): SpeedVerdict {
  if (actualKmh === null || limitKmh === null) return "unknown";
  if (actualKmh > limitKmh + criticalOverKmh) return "critical";
  return actualKmh > limitKmh + toleranceKmh ? "over" : "ok";
}
