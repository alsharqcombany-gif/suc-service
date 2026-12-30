import { riyadhDateKey, riyadhDayStart } from "../reports/model";
import { TRACKING_CONFIG } from "./config";
import { distanceM, type LatLng } from "./geo";

/**
 * Movement history (Admin): one person's recorded trips per Asia/Riyadh month
 * and day. Pure helpers; storage is in server.ts. Routes are drawn only from
 * stored GPS points; nothing here estimates or fills in positions.
 */

const MONTH_KEY = /^(\d{4})-(\d{2})$/;

export type HistoryMonth = Readonly<{
  /** YYYY-MM (Asia/Riyadh). */
  key: string;
  /** Window as epoch ms: [start, end). */
  start: number;
  end: number;
  /** Navigable neighbours; null past `historyMonths` or the current month. */
  previous: string | null;
  next: string | null;
}>;

function monthStart(key: string): number | null {
  const match = MONTH_KEY.exec(key);
  if (!match) return null;
  return riyadhDayStart(`${match[1]}-${match[2]}-01`);
}

function shiftMonth(key: string, months: number): string {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Oldest month the movement history lists. Trips are permanent; only their GPS routes expire (see `routeRetention`). */
export function earliestHistoryMonth(now: number): string {
  return shiftMonth(riyadhDateKey(now).slice(0, 7), -(TRACKING_CONFIG.historyMonths - 1));
}

/**
 * Whether a trip's raw GPS route is still stored: points older than
 * `retentionDays` are deleted daily by the database. "expired" when the whole
 * trip is before the cutoff, "partial" when it started before it.
 */
export function routeRetention(startedAt: string, endedAt: string | null, retentionDays: number, now: number): "kept" | "partial" | "expired" {
  const cutoff = now - retentionDays * 24 * 60 * 60_000;
  if (endedAt !== null && Date.parse(endedAt) < cutoff) return "expired";
  return Date.parse(startedAt) < cutoff ? "partial" : "kept";
}

/** The requested month, or the current one when missing, malformed, in the future, or older than `historyMonths`. */
export function resolveHistoryMonth(value: unknown, now: number): HistoryMonth {
  const current = riyadhDateKey(now).slice(0, 7);
  const earliest = earliestHistoryMonth(now);
  const requested = typeof value === "string" && monthStart(value) !== null ? value : current;
  const key = requested > current || requested < earliest ? current : requested;
  const start = monthStart(key)!;
  const end = monthStart(shiftMonth(key, 1))!;
  return {
    key,
    start,
    end,
    previous: key > earliest ? shiftMonth(key, -1) : null,
    next: key < current ? shiftMonth(key, 1) : null,
  };
}

/** Length of a drawn (already filtered) path in metres; null without at least two points. */
export function pathDistanceM(path: readonly LatLng[]): number | null {
  if (path.length < 2) return null;
  let total = 0;
  for (let index = 1; index < path.length; index += 1) total += distanceM(path[index - 1], path[index]);
  return total;
}

export type HistoryTrip = Readonly<{
  id: string;
  number: number | null;
  origin: string | null;
  destination: string | null;
  startedAt: string;
  /** Null while the trip is still open. */
  endedAt: string | null;
  /** Length of the recorded path; null when fewer than two usable GPS points were stored. */
  distanceM: number | null;
  /** Stored GPS points in the trip window (before the path filter). */
  pointCount: number;
  /** The trip's GPS points were deleted after the retention period; the trip record itself is kept. */
  routeExpired: boolean;
  /** Trip reason (Driver trips since 2026-12-12; a `TripPurpose` key) and the written reason for "other"; null when none. */
  purpose: string | null;
  purposeNote: string | null;
  /** The recorded reason (signed, short-lived), and whether its file was deleted after 90 days. */
  purposeVoiceUrl?: string | null;
  purposeVoiceGone?: boolean;
}>;

export type HistoryDay = Readonly<{ key: string; trips: HistoryTrip[] }>;

/** Trips grouped by the Asia/Riyadh day they started, newest day and trip first. */
export function groupTripsByDay(trips: readonly HistoryTrip[]): HistoryDay[] {
  const sorted = [...trips].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const days: { key: string; trips: HistoryTrip[] }[] = [];
  for (const trip of sorted) {
    const key = riyadhDateKey(Date.parse(trip.startedAt));
    const last = days[days.length - 1];
    if (last?.key === key) last.trips.push(trip);
    else days.push({ key, trips: [trip] });
  }
  return days;
}
