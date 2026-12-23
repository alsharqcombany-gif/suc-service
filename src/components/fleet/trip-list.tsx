"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Messages } from "@/i18n/types";
import { useMemo } from "react";
import { usePagedList } from "@/components/layout/load-more";
import { loadMoreTrips } from "@/features/trips/actions";
import { NO_TRIP_FILTERS, type MyTrip, type TripFilters } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";

const NO_TRIPS: MyTrip[] = [];

const keyOf = (filters: TripFilters) => JSON.stringify([filters.query.trim(), filters.status, filters.branchId]);

/**
 * A trip list read from the server page by page (2026-12-17; it was the newest 500 trips, all sent
 * at once). The server renders the first page for `initial`; "Load more" reads the next one; other
 * `filters` read their own first page. Open trips are shown from `data.open` (read fresh on every
 * render), so their status, distance and speed are current on every page. Pages already loaded stay
 * across the 30 s refresh while no trip has ended (`data.ended`, the list version).
 */
export function useTripList(data: MyTripsData | null, size: number, filters: TripFilters = NO_TRIP_FILTERS, initial: TripFilters = NO_TRIP_FILTERS) {
  const list = usePagedList<MyTrip>({
    initial: data?.page.items ?? NO_TRIPS,
    initialHasMore: data?.page.hasMore ?? false,
    initialCursor: data?.page.cursor ?? null,
    initialKey: keyOf(initial),
    filterKey: keyOf(filters),
    version: String(data?.ended ?? 0),
    fetchPage: (_after, key, cursor) => {
      const [query, status, branchId] = JSON.parse(key) as [string, string, string];
      return loadMoreTrips({ query, status, branchId }, cursor ?? null, size);
    },
  });
  const openTrips = data?.open ?? NO_TRIPS;
  const open = useMemo(() => new Map(openTrips.map((trip) => [trip.id, trip])), [openTrips]);
  const items = useMemo(() => list.items.map((trip) => open.get(trip.id) ?? trip), [list.items, open]);
  return { ...list, items };
}

/**
 * The trip a search result names (`/trips?q=TR-12`), as this list's filters. The query goes to the server with
 * the list's own scope, so it finds the trip even when it is not on the first page.
 */
export function useSearchedTrips(): { query: string; filters: TripFilters } {
  const query = (useSearchParams().get("q") ?? "").trim().slice(0, SEARCHED_MAX);
  const filters = useMemo(() => (query ? { ...NO_TRIP_FILTERS, query } : NO_TRIP_FILTERS), [query]);
  return { query, filters };
}
const SEARCHED_MAX = 80;

/** Says which trips are listed after a search, with the way back to all of them. */
export function SearchedTripsNotice({ query, messages }: Readonly<{ query: string; messages: Messages }>) {
  if (!query) return null;
  return <p className="notice tone-info fleet-panel-note" role="status">{messages.search.trips.filtered.replace("{query}", query)} · <Link href="/trips">{messages.search.trips.showAll}</Link></p>;
}
