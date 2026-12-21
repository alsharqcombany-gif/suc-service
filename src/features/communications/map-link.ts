import { isShortMapLink, readMapLink, type SharedLocation } from "./text";

const MAX_HOPS = 4;
const TIMEOUT_MS = 5_000;

/** Hosts a short link may lead through. Nothing else is ever requested. */
function mayFollow(value: string): boolean {
  if (isShortMapLink(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && (url.hostname === "www.google.com" || url.hostname === "maps.google.com") && !url.username;
  } catch {
    return false;
  }
}

/**
 * Follows a Google Maps short link, reading only the redirect addresses (never a
 * page), until one names the coordinates. Null when none does, or on any failure.
 */
export async function resolveShortMapLink(link: string, request: typeof fetch = fetch): Promise<SharedLocation | null> {
  let next = link;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    for (let hop = 0; hop < MAX_HOPS && mayFollow(next); hop++) {
      const response = await request(next, { redirect: "manual", signal, cache: "no-store" });
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) return null;
      next = new URL(location, next).href;
      // A consent page keeps the real address in `continue`.
      const target = new URL(next);
      if (target.hostname === "consent.google.com") next = target.searchParams.get("continue") ?? next;
      const place = readMapLink(next);
      if (place?.point) return place;
    }
  } catch {
    return null;
  }
  return null;
}
