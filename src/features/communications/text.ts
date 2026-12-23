/**
 * What a message's text contains: links and shared locations.
 *
 * A location is an ordinary text message holding a map link, like the links
 * people paste from Google Maps, so it needs no separate storage and still opens
 * anywhere the text is read. The chat draws it as a map card.
 */

export type MapPoint = Readonly<{ lat: number; lng: number }>;

export type SharedLocation = Readonly<{
  /** The map link as written; opening it opens the map. */
  url: string;
  /** Null for a short link (maps.app.goo.gl), whose place only the map service knows. */
  point: MapPoint | null;
  /** The place's name, when the link carries one. */
  name: string | null;
}>;

export type TextPart = Readonly<{ text: string; href: string | null }>;

const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s<>"]+/gi;

/** A link ends before the punctuation that closes the sentence around it. */
function trimLink(raw: string): string {
  let link = raw.replace(/[.,;:!?'،؛؟»]+$/u, "");
  while (link.endsWith(")") && link.split(")").length > link.split("(").length) link = link.slice(0, -1).replace(/[.,;:!?'،؛؟»]+$/u, "");
  return link;
}

/** The text split into plain parts and http(s) links, in order. */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const link = trimLink(match[0]);
    const href = /^www\./i.test(link) ? `https://${link}` : link;
    if (!parseUrl(href)) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index), href: null });
    parts.push({ text: link, href });
    end = match.index + link.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), href: null });
  return parts;
}

function parseUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".") ? url : null;
  } catch {
    return null;
  }
}

const GOOGLE_HOST = /^(?:www\.|maps\.)?google\.(?:com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/;

/** A Google Maps "share" link: the place is known only after following it. */
export function isShortMapLink(value: string): boolean {
  const url = parseUrl(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return false;
  return (url.hostname === "maps.app.goo.gl" && url.pathname.length > 1) || (url.hostname === "goo.gl" && url.pathname.startsWith("/maps/"));
}

function isGoogleMap(url: URL): boolean {
  return GOOGLE_HOST.test(url.hostname) && (url.hostname.startsWith("maps.") || /^\/maps(?:\/|$)/.test(url.pathname));
}

function point(lat: string | undefined, lng: string | undefined): MapPoint | null {
  if (lat === undefined || lng === undefined) return null;
  const value = { lat: Number(lat), lng: Number(lng) };
  // Web maps end near 85°.
  return Number.isFinite(value.lat) && Number.isFinite(value.lng) && Math.abs(value.lat) <= 85 && Math.abs(value.lng) <= 180 ? value : null;
}

const PAIR = String.raw`(-?\d{1,2}(?:\.\d+)?),\s*\+?(-?\d{1,3}(?:\.\d+)?)`;
const PAIR_ONLY = new RegExp(String.raw`^\s*(?:loc:)?${PAIR}\s*(?:\((.*)\))?\s*$`);
const PAIR_SEGMENT = new RegExp(String.raw`/(?:place|search|dir/[^/]*)/${PAIR}(?:[/?]|$)`);
const PAIR_VIEW = new RegExp(String.raw`/@${PAIR}(?:,|/|$)`);

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

/** The place a map link points to, or null when the link is not a map place. Short links have no point yet. */
export function readMapLink(value: string): SharedLocation | null {
  const url = parseUrl(value);
  if (!url) return null;
  if (isShortMapLink(value)) return { url: value, point: null, name: null };
  if (!isGoogleMap(url) && url.hostname !== "maps.apple.com") return null;

  const path = decode(url.pathname);
  const place = /\/place\/([^/@]+)/.exec(path)?.[1].trim() ?? null;
  // "24°42'49.0"N 46°40'31.4"E" and plain coordinates are not names.
  let name = place && !/°/.test(place) && !PAIR_ONLY.test(place) ? place : null;

  for (const key of ["q", "query", "ll", "daddr", "destination", "center"]) {
    const match = PAIR_ONLY.exec(url.searchParams.get(key) ?? "");
    const found = match && point(match[1], match[2]);
    if (found) return { url: value, point: found, name: match[3]?.trim() || name };
  }
  // The place's own pin comes before the centre of the view (@).
  const pin = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(path);
  const match = pin ?? PAIR_SEGMENT.exec(path) ?? PAIR_VIEW.exec(path);
  const found = match && point(match[1], match[2]);
  if (!found) return null;
  name ??= url.searchParams.get("q")?.trim() || null;
  return { url: value, point: found, name };
}

/** The first location shared in a message, and the text written around it. */
export function readSharedLocation(body: string): { location: SharedLocation; text: string } | null {
  for (const part of splitLinks(body)) {
    const location = part.href ? readMapLink(part.href) : null;
    if (location) return { location, text: body.replace(part.text, "").replace(/[ \t]+$/gm, "").trim() };
  }
  return null;
}

/** The place in text somebody pasted: a map link (alone or inside a message) or plain "lat, lng" coordinates. Null when there is none. */
export function readPlace(value: string): SharedLocation | null {
  const text = value.trim();
  const pair = PAIR_ONLY.exec(text);
  const found = pair && point(pair[1], pair[2]);
  return found ? { url: locationMessage(found), point: found, name: null } : readSharedLocation(text)?.location ?? null;
}

/** One line for lists and notifications: a shared location reads "📍 Location", not as a long link. */
export function messageSummary(body: string, locationLabel: string): string {
  const shared = readSharedLocation(body);
  return shared ? [`📍 ${shared.location.name ?? locationLabel}`, shared.text].filter(Boolean).join(" · ") : body;
}

/** The text sent for a location picked in the chat. */
export function locationMessage({ lat, lng }: MapPoint): string {
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

const TILE = 256;

export type MapTile = Readonly<{ key: string; url: string; left: number; top: number }>;

/** Street-map tiles covering a `width`×`height` picture centred on the point; `left`/`top` are offsets from its centre. */
export function mapTiles({ lat, lng }: MapPoint, zoom: number, width: number, height: number): MapTile[] {
  const count = 2 ** zoom;
  const x = ((lng + 180) / 360) * count * TILE;
  const radians = (lat * Math.PI) / 180;
  const y = ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * count * TILE;
  const tiles: MapTile[] = [];
  for (let row = Math.floor((y - height / 2) / TILE); row * TILE < y + height / 2; row++) {
    if (row < 0 || row >= count) continue;
    for (let column = Math.floor((x - width / 2) / TILE); column * TILE < x + width / 2; column++) {
      const wrapped = ((column % count) + count) % count;
      tiles.push({
        key: `${row}:${column}`,
        url: `https://tile.openstreetmap.org/${zoom}/${wrapped}/${row}.png`,
        left: Math.round(column * TILE - x),
        top: Math.round(row * TILE - y),
      });
    }
  }
  return tiles;
}
