import type { MyTrip } from "../trips/model";
import { taskTime, type WorkReport } from "./model";

/**
 * The Worker's page "My work" (user request 2026-12-30): tasks and trips in one list, newest first. Each of the two is
 * read from the server page by page, so the list goes down only as far as both are known: an older task is not shown
 * before the trips that come between are here too.
 */
export type WorkEntry<R extends WorkReport = WorkReport, T extends MyTrip = MyTrip> =
  | Readonly<{ kind: "work"; id: string; at: string; report: R }>
  | Readonly<{ kind: "trip"; id: string; at: string; trip: T }>;

type Loaded<Item> = Readonly<{ items: readonly Item[]; hasMore: boolean }>;

/** When a trip happened: its end, else its start; one without either (never expected) counts as now. */
export function tripTime(trip: Pick<MyTrip, "startedAt" | "endedAt">, now: string): string {
  return trip.endedAt ?? trip.startedAt ?? now;
}

/** The oldest moment a list is complete to: everything, once it has no more pages. */
function knownSince(times: readonly string[], hasMore: boolean): number {
  return hasMore ? Math.min(...times.map((time) => Date.parse(time))) : -Infinity;
}

/**
 * The entries to show, and which list "Load more" reads next (null: both are complete). An open trip, and the record a
 * link names (`keep`), are always shown.
 */
export function workTimeline<R extends WorkReport, T extends MyTrip>(reports: Loaded<R>, trips: Loaded<T>, now: string, keep: readonly (string | null)[] = []): { entries: WorkEntry<R, T>[]; next: "work" | "trip" | null } {
  const work = reports.items.map((report): WorkEntry<R, T> => ({ kind: "work", id: report.id, at: taskTime(report), report }));
  const rides = trips.items.map((trip): WorkEntry<R, T> => ({ kind: "trip", id: trip.id, at: tripTime(trip, now), trip }));
  const workSince = knownSince(work.map((entry) => entry.at), reports.hasMore);
  const tripsSince = knownSince(rides.map((entry) => entry.at), trips.hasMore);
  const since = Math.max(workSince, tripsSince);
  const entries = [...work, ...rides].filter((entry) => Date.parse(entry.at) >= since || keep.includes(entry.id) || (entry.kind === "trip" && entry.trip.endedAt === null));
  const next = since === -Infinity ? null : workSince >= tripsSince ? "work" : "trip";
  return { entries, next };
}
