import { cleanQuery, matchesText } from "../search/model";
import { isInServiceRegion, type LatLng } from "./geo";

/**
 * A place written by hand on a map (user request 2026-12-30): "حي النرجس الرياض", "شارع التحلية جدة". The branches are
 * looked through first, then OpenStreetMap, the source of the map itself. Only what the person wrote is sent there, and
 * only when they press search: its rules forbid asking on every letter.
 */
const SEARCH_URL = "https://nominatim.openstreetmap.org/search";
const TIMEOUT_MS = 10_000;
/** OpenStreetMap answers at most one question a second. */
const PAUSE_MS = 1_100;
export const PLACE_RESULTS = 5;
/** Places around the person or their branch come first: this many degrees to each side (about 50 km). */
const NEAR_DEGREES = 0.5;

export type FoundPlace = Readonly<{ name: string; point: LatLng }>;

export function placeSearchUrl(query: string, locale: string, near: LatLng | null): string {
  const url = new URL(SEARCH_URL);
  const values: Record<string, string> = { format: "jsonv2", q: query, countrycodes: "sa", limit: String(PLACE_RESULTS), "accept-language": `${locale},ar,en` };
  if (near) values.viewbox = [near.lng - NEAR_DEGREES, near.lat + NEAR_DEGREES, near.lng + NEAR_DEGREES, near.lat - NEAR_DEGREES].map((value) => value.toFixed(3)).join(",");
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  return url.href;
}

/** The places in an answer: the first three parts of each address are its name ("النرجس، بلدية الشمال، محافظة الرياض"). */
export function readPlaceResults(answer: unknown): FoundPlace[] {
  if (!Array.isArray(answer)) return [];
  const found: FoundPlace[] = [];
  for (const item of answer as { lat?: unknown; lon?: unknown; display_name?: unknown }[]) {
    if (typeof item?.lat !== "string" || typeof item.lon !== "string" || typeof item.display_name !== "string") continue;
    const point = { lat: Number(item.lat), lng: Number(item.lon) };
    const name = item.display_name.split(/[,،]/).map((part) => part.trim()).filter(Boolean).slice(0, 3).join("، ");
    // The parts of one long street come as separate results with one name.
    if (name && isInServiceRegion(point) && !found.some((place) => place.name === name)) found.push({ name, point });
  }
  return found;
}

/** "حي النرجس" is only "النرجس" on the map: the same words without the ones that say what kind of place it is. Null when nothing changes. */
export function withoutPlaceKind(query: string): string | null {
  const words = query.split(" ");
  const rest = words.filter((word) => !/^(?:حي|حى|مدينة|مدينه|محافظة|محافظه|منطقة|منطقه|district|city)$/i.test(word));
  return rest.length > 0 && rest.length < words.length ? rest.join(" ") : null;
}

export function matchPlaces<T extends Readonly<{ name: string }>>(query: string, places: readonly T[]): T[] {
  const wanted = cleanQuery(query);
  const bare = wanted && (withoutPlaceKind(wanted) ?? wanted);
  return bare ? places.filter((place) => matchesText(bare, [place.name])).slice(0, PLACE_RESULTS) : [];
}

/** Null when the map could not be asked (no connection, or it refused). */
export async function searchPlaces(text: string, locale: string, near: LatLng | null, request: typeof fetch = fetch, pauseMs = PAUSE_MS): Promise<FoundPlace[] | null> {
  const query = cleanQuery(text);
  if (!query) return [];
  const ask = async (words: string) => {
    const response = await request(placeSearchUrl(words, locale, near), { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: "omit" });
    if (!response.ok) throw new Error("refused");
    return readPlaceResults(await response.json());
  };
  try {
    const found = await ask(query);
    const bare = found.length === 0 ? withoutPlaceKind(query) : null;
    if (!bare) return found;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    return await ask(bare);
  } catch {
    return null;
  }
}
