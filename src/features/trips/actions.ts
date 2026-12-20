"use server";

import { authorize, isLimitedToTask } from "@/features/auth/session";
import { loadTaskLock } from "@/features/availability/server";
import { isUuid, normalizePlate } from "@/features/maintenance/model";
import { noteDriverTripStarted, noteTripStarted, reportMaintenanceError } from "@/features/maintenance/server";
import { DASHBOARD_TRIPS } from "@/features/driver/model";
import { parseExpectedArrival, parseOdometer, parseTripDestination, parseTripPurpose, TRIP_PAGE_SIZE, TRIP_STATUSES, tripScopeOf, type MyTrip } from "./model";
import { endMyTrip, loadTripPage, parseTripCursor, reportTripsError, startMyTrip, type EndTripError, type StartTripError } from "./server";

/** `lastOdometerKm`: the vehicle's highest recorded reading, with `odometerBelowLast`. */
export type MyTripActionResult = Readonly<{ ok: true } | { ok: false; error: StartTripError | EndTripError | "forbidden" | "arrival"; lastOdometerKm?: number }>;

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
  if (!auth.ok || !auth.user.permissions.includes("tracking:report")) return { ok: false, error: "forbidden" };
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const destination = parseTripDestination(source.destination);
  const origin = source.origin as { lat?: unknown; lng?: unknown } | undefined;
  if (!destination) return { ok: false, error: "invalid" };
  if (!origin || typeof origin.lat !== "number" || typeof origin.lng !== "number" || !Number.isFinite(origin.lat) || !Number.isFinite(origin.lng)) return { ok: false, error: "invalid" };
  const vehicleId = source.vehicleId === "" || source.vehicleId === undefined ? null : source.vehicleId;
  const cardId = source.cardId === "" || source.cardId === undefined ? null : source.cardId;
  const taskId = source.taskId === "" || source.taskId === undefined ? null : source.taskId;
  if ((vehicleId !== null && !isUuid(vehicleId)) || (cardId !== null && !isUuid(cardId)) || (taskId !== null && !isUuid(taskId))) return { ok: false, error: "invalid" };
  // During an active task only that task's own trip may start (also refused by the database).
  if ((await isLimitedToTask(auth.user)) && !(await loadTaskLock(auth.user.id))?.some((active) => active.taskId !== null && active.taskId === taskId?.toLowerCase())) return { ok: false, error: "activeTask" };
  // Driver: a typed plate instead of a vehicle id (ignored when a task gives the vehicle).
  const plate = source.plate === "" || source.plate === undefined ? null : normalizePlate(source.plate);
  if (plate !== null && (plate.length < 2 || plate.length > 20)) return { ok: false, error: "plate" };
  const startOdometerKm = parseOdometer(source.odometer);
  if (startOdometerKm === undefined) return { ok: false, error: "odometer" };
  const now = Date.now();
  const expectedArrivalAt = parseExpectedArrival(source.expectedArrival, now);
  if (expectedArrivalAt === undefined) return { ok: false, error: "arrival" };
  const actor = { id: auth.user.id, unrestricted: auth.user.role === "developer" };
  const scope = tripScopeOf(auth.user.permissions, auth.user.role);
  // Trip reason: required for Driver trips (2026-12-12), ignored for other scopes.
  const purpose = scope === "driver" ? parseTripPurpose(source.purpose, source.purposeNote) : null;
  if (scope === "driver" && !purpose) return { ok: false, error: "purpose" };
  try {
    const result = await startMyTrip(actor, destination, { lat: origin.lat, lng: origin.lng }, {
      vehicleId,
      cardId,
      expectedArrivalAt,
      // Readings and tasks are Driver-only; other scopes ignore a reading and refuse a task.
      startOdometerKm: scope === "driver" ? startOdometerKm : null,
      assignedTaskId: taskId?.toLowerCase() ?? null,
      plate: scope === "driver" && taskId === null ? plate : null,
      branchId: auth.user.branchId,
      purpose,
    }, scope);
    if (!result.ok) return result;
    if (result.cardId) {
      try {
        if (auth.user.permissions.includes("maintenance:manage")) await noteTripStarted(actor, result.cardId, result.tripNumber);
        else if (scope === "driver") await noteDriverTripStarted(actor.id, result.cardId, result.tripNumber);
      } catch (error) {
        // The trip is saved; the card history update is best effort.
        reportMaintenanceError("tripLink", error);
      }
    }
    return { ok: true };
  } catch (error) {
    reportTripsError("start", error);
    return { ok: false, error: "failed" };
  }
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
