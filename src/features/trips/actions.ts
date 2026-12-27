"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { DASHBOARD_TRIPS } from "@/features/driver/model";
import { parseOdometer, TRIP_PAGE_SIZE, TRIP_STATUSES, tripScopeOf, type MyTrip } from "./model";
import { endMyTrip, loadTripPage, parseTripCursor, reportTripsError } from "./server";
import { startTripOf, type MyTripActionResult } from "./start";

export type { MyTripActionResult };

export type TripPageResponse = { ok: true; items: MyTrip[]; hasMore: boolean; cursor: string | null } | { ok: false };

const QUERY_MAX = 100;

/**
 * The next page of the caller's trip list (`trips:own`, read-only; 2026-12-17): the same scope as
 * My Trips (own trips, plus supervised vehicles' for card managers), `filters` as on the page
 * (text, status, branch; "" = any), after `cursor` (null: the first page, when a filter changes).
 * `size` is one of the list sizes the pages use. Every input is checked here.
 */
export async function loadMoreTrips(filters: unknown, cursor: unknown, size: unknown): Promise<TripPageResponse> {
  const value = filters && typeof filters === "object" ? filters as Record<string, unknown> : null;
  const query = value?.query;
  const status = value?.status;
  const branchId = value?.branchId;
  if (typeof query !== "string" || query.length > QUERY_MAX) return { ok: false };
  if (!(status === "" || (TRIP_STATUSES as readonly unknown[]).includes(status)) || !(branchId === "" || isUuid(branchId))) return { ok: false };
  if (size !== TRIP_PAGE_SIZE && size !== DASHBOARD_TRIPS) return { ok: false };
  const after = cursor === null ? null : parseTripCursor(cursor);
  if (cursor !== null && !after) return { ok: false };
  const auth = await authorize("trips:own", { readOnly: true });
  if (!auth.ok) return { ok: false };
  const actor = { id: auth.user.id, unrestricted: auth.user.role === "developer" };
  try {
    const page = await loadTripPage(actor, tripScopeOf(auth.user.permissions, auth.user.role), { query, status: status as string, branchId: (branchId as string).toLowerCase() }, after, size);
    return { ok: true, items: page.items, hasMore: page.hasMore, cursor: page.cursor };
  } catch (error) {
    reportTripsError("page", error);
    return { ok: false };
  }
}

/**
 * Starts the caller's own trip (`trips:own` for the trip, `tracking:report`
 * because the trip drives field tracking). A trip linked to a just-detected
 * maintenance card moves that card to "on the way to the workshop".
 */
export async function startOwnTrip(input: unknown): Promise<MyTripActionResult> {
  const auth = await authorize("trips:own", { duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  return startTripOf(auth.user, input);
}

/** Ends the caller's open trip; Drivers send the arrival odometer (required, not lower than the departure reading). */
export async function endOwnTrip(input?: unknown): Promise<MyTripActionResult> {
  const auth = await authorize("trips:own", { duringTask: true });
  if (!auth.ok || !auth.user.permissions.includes("tracking:report")) return { ok: false, error: "forbidden" };
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const endOdometerKm = parseOdometer(source.odometer);
  if (endOdometerKm === undefined) return { ok: false, error: "odometer" };
  try {
    return await endMyTrip({ id: auth.user.id, unrestricted: auth.user.role === "developer" }, tripScopeOf(auth.user.permissions, auth.user.role), endOdometerKm);
  } catch (error) {
    reportTripsError("end", error);
    return { ok: false, error: "failed" };
  }
}
