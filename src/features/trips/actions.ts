"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { noteTripStarted, reportMaintenanceError } from "@/features/maintenance/server";
import { endTrip } from "@/features/tracking/server";
import { parseExpectedArrival, tripScopeOf } from "./model";
import { reportTripsError, startMyTrip, type StartTripError } from "./server";

export type MyTripActionResult = Readonly<{ ok: true } | { ok: false; error: StartTripError | "forbidden" | "arrival" }>;

/**
 * Starts the caller's own trip (`trips:own` for the trip, `tracking:report`
 * because the trip drives field tracking). A trip linked to a just-detected
 * maintenance card moves that card to "on the way to the workshop".
 */
export async function startOwnTrip(input: unknown): Promise<MyTripActionResult> {
  const auth = await authorize("trips:own");
  if (!auth.ok || !auth.user.permissions.includes("tracking:report")) return { ok: false, error: "forbidden" };
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const destination = source.destination as { type?: unknown; id?: unknown } | undefined;
  const origin = source.origin as { lat?: unknown; lng?: unknown } | undefined;
  if (!destination || (destination.type !== "branch" && destination.type !== "center") || !isUuid(destination.id)) return { ok: false, error: "invalid" };
  if (!origin || typeof origin.lat !== "number" || typeof origin.lng !== "number" || !Number.isFinite(origin.lat) || !Number.isFinite(origin.lng)) return { ok: false, error: "invalid" };
  const vehicleId = source.vehicleId === "" || source.vehicleId === undefined ? null : source.vehicleId;
  const cardId = source.cardId === "" || source.cardId === undefined ? null : source.cardId;
  if ((vehicleId !== null && !isUuid(vehicleId)) || (cardId !== null && !isUuid(cardId))) return { ok: false, error: "invalid" };
  const now = Date.now();
  const expectedArrivalAt = parseExpectedArrival(source.expectedArrival, now);
  if (expectedArrivalAt === undefined) return { ok: false, error: "arrival" };
  const actor = { id: auth.user.id, unrestricted: auth.user.role === "developer" };
  try {
    const result = await startMyTrip(actor, { type: destination.type, id: destination.id }, { lat: origin.lat, lng: origin.lng }, { vehicleId, cardId, expectedArrivalAt }, tripScopeOf(auth.user.permissions));
    if (!result.ok) return result;
    if (result.cardId && auth.user.permissions.includes("maintenance:manage")) {
      try {
        await noteTripStarted(actor, result.cardId, result.tripNumber);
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

export async function endOwnTrip(): Promise<MyTripActionResult> {
  const auth = await authorize("trips:own");
  if (!auth.ok || !auth.user.permissions.includes("tracking:report")) return { ok: false, error: "forbidden" };
  try {
    await endTrip(auth.user.id);
    return { ok: true };
  } catch (error) {
    reportTripsError("end", error);
    return { ok: false, error: "failed" };
  }
}
