import { distanceM, type LatLng } from "./geo";

/**
 * The road from the driver to the chosen destination, drawn on the map (user request 2026-12-30). It comes from the
 * OpenStreetMap routing server of FOSSGIS: the two points are sent there and nothing about the person or the trip.
 * Its rules: at most one question a second, the source named on the map, and a link to correct the map.
 */
const ROAD_URL = "https://routing.openstreetmap.de/routed-car/route/v1/driving/";
export const FIX_MAP_URL = "https://www.openstreetmap.org/fixthemap";
const TIMEOUT_MS = 10_000;
/** The wait before a question: a place changed within it is not asked about. */
export const ROAD_PAUSE_MS = 1_000;
/** Farther than this the whole road is seen from so high that its small turns only make the answer heavy. */
const DETAILED_M = 150_000;

/** Four decimals: about ten metres, enough to find the street. */
const place = (point: LatLng) => `${point.lng.toFixed(4)},${point.lat.toFixed(4)}`;

export function roadUrl(from: LatLng, to: LatLng): string {
  return `${ROAD_URL}${place(from)};${place(to)}?overview=${distanceM(from, to) > DETAILED_M ? "simplified" : "full"}&geometries=geojson`;
}

/** The points of the road, or null when the answer has none. */
export function readRoad(answer: unknown): LatLng[] | null {
  const line = (answer as { routes?: { geometry?: { coordinates?: unknown } }[] } | null)?.routes?.[0]?.geometry?.coordinates;
  if (!Array.isArray(line)) return null;
  const points: LatLng[] = [];
  for (const pair of line as unknown[]) {
    if (!Array.isArray(pair) || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1])) return null;
    points.push({ lat: pair[1] as number, lng: pair[0] as number });
  }
  return points.length > 1 ? points : null;
}

/** Null when there is no road, no connection, or the server refused. */
export async function findRoad(from: LatLng, to: LatLng, signal?: AbortSignal, request: typeof fetch = fetch): Promise<LatLng[] | null> {
  try {
    const limit = AbortSignal.timeout(TIMEOUT_MS);
    const response = await request(roadUrl(from, to), { signal: signal ? AbortSignal.any([signal, limit]) : limit, credentials: "omit" });
    return response.ok ? readRoad(await response.json()) : null;
  } catch {
    return null;
  }
}
