import "server-only";
import { isLimitedToTask, type CurrentUser } from "@/features/auth/session";
import { loadTaskLock } from "@/features/availability/server";
import { isUuid, normalizePlate } from "@/features/maintenance/model";
import { noteDriverTripStarted, noteTripStarted, reportMaintenanceError } from "@/features/maintenance/server";
import { eventNow, syncContext } from "@/features/offline/context";
import { detectVoiceType, VOICE_MAX_BYTES } from "@/features/work/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseExpectedArrival, parseOdometer, parseTripDestination, parseTripPurpose, tripScopeOf } from "./model";
import { reportTripsError, startMyTrip, type EndTripError, type StartTripError } from "./server";

/** `lastOdometerKm`: the vehicle's highest recorded reading, with `odometerBelowLast`. */
export type MyTripActionResult = Readonly<{ ok: true } | { ok: false; error: StartTripError | EndTripError | "forbidden" | "arrival"; lastOdometerKm?: number }>;

/**
 * Checks what the start form sent and starts the trip of a person already authorized for `trips:own` (the page's
 * action, and a start recorded on the device: `tripId` is then the id it was given there). `voice`: the reason for
 * "other", spoken instead of written (Driver); ignored with any other reason.
 */
export async function startTripOf(user: CurrentUser, input: unknown, tripId?: string, voice: Uint8Array | null = null): Promise<MyTripActionResult> {
  if (!user.permissions.includes("tracking:report")) return { ok: false, error: "forbidden" };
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
  // A trip an earlier request already started is what limits the account now: `startMyTrip` finds it.
  if (!(await startedEarlier(user.id, tripId)) && (await isLimitedToTask(user)) && !(await loadTaskLock(user.id))?.some((active) => active.taskId !== null && active.taskId === taskId?.toLowerCase())) return { ok: false, error: "activeTask" };
  // Driver: a typed plate instead of a vehicle id (ignored when a task gives the vehicle).
  const plate = source.plate === "" || source.plate === undefined ? null : normalizePlate(source.plate);
  if (plate !== null && (plate.length < 2 || plate.length > 20)) return { ok: false, error: "plate" };
  const startOdometerKm = parseOdometer(source.odometer);
  if (startOdometerKm === undefined) return { ok: false, error: "odometer" };
  const now = eventNow();
  const expectedArrivalAt = parseExpectedArrival(source.expectedArrival, now);
  if (expectedArrivalAt === undefined) return { ok: false, error: "arrival" };
  const actor = { id: user.id, unrestricted: user.role === "developer" };
  const scope = tripScopeOf(user.permissions, user.role);
  // Trip reason: required for Driver trips (2026-12-12), ignored for other scopes.
  const purpose = scope === "driver" ? parseTripPurpose(source.purpose, source.purposeNote, voice !== null) : null;
  if (scope === "driver" && !purpose) return { ok: false, error: "purpose" };
  const recorded = purpose?.purpose === "other" ? voice : null;
  if (recorded && (recorded.byteLength > VOICE_MAX_BYTES || !detectVoiceType(recorded))) return { ok: false, error: "voice" };
  try {
    const result = await startMyTrip(actor, destination, { lat: origin.lat, lng: origin.lng }, {
      vehicleId,
      cardId,
      expectedArrivalAt,
      // Readings and tasks are Driver-only; other scopes ignore a reading and refuse a task.
      startOdometerKm: scope === "driver" ? startOdometerKm : null,
      assignedTaskId: taskId?.toLowerCase() ?? null,
      plate: scope === "driver" && taskId === null ? plate : null,
      branchId: user.branchId,
      purpose,
      purposeVoice: recorded,
      tripId,
    }, scope);
    if (!result.ok) return result;
    if (result.cardId) {
      try {
        if (user.permissions.includes("maintenance:manage")) await noteTripStarted(actor, result.cardId, result.tripNumber);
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

async function startedEarlier(userId: string, tripId: string | undefined): Promise<boolean> {
  if (!tripId || !syncContext()?.replay) return false;
  const { data, error } = await createSupabaseAdminClient().from("trips").select("id").eq("id", tripId).eq("driver_id", userId).maybeSingle();
  return !error && data !== null;
}
