"use server";

import { authorize } from "@/features/auth/session";
import { travelerRolesFor } from "@/features/auth/permissions";
import { listCardPhotos, reportPhotoError } from "@/features/photos/server";
import type { UploadedPhoto } from "@/features/photos/model";
import { isUuid, parseZoneInput } from "./model";
import { addTripNote, closeTrip, endTrip, hasActiveTrip, loadHistoryRoute, loadLiveTracking, loadTripDetail, parseNoteBody, reportTrackingError, saveZone, startTrip, type CloseTripError, type HistoryRoute, type LiveTracking, type TripDetail, type TripError } from "./server";

export type TripActionResult = Readonly<{ ok: true } | { ok: false; error: TripError | "forbidden" }>;

/** Starts a trip from the device's current position to a geofenced branch or center. */
export async function startFieldTrip(destination: unknown, origin: unknown): Promise<TripActionResult> {
  const auth = await authorize("tracking:report");
  // Driver trips need a vehicle and odometer readings: they start and end only through My Trips (startOwnTrip/endOwnTrip).
  if (!auth.ok || auth.user.role === "driver") return { ok: false, error: "forbidden" };
  const target = destination as { type?: unknown; id?: unknown } | null;
  const point = origin as { lat?: unknown; lng?: unknown } | null;
  if (!target || (target.type !== "branch" && target.type !== "center") || !isUuid(target.id)) return { ok: false, error: "invalid" };
  if (!point || typeof point.lat !== "number" || typeof point.lng !== "number" || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    return { ok: false, error: "invalid" };
  }
  try {
    return await startTrip(auth.user.id, { type: target.type, id: target.id }, { lat: point.lat, lng: point.lng });
  } catch (error) {
    reportTrackingError("startTrip", error);
    return { ok: false, error: "failed" };
  }
}

export async function endFieldTrip(): Promise<TripActionResult> {
  const auth = await authorize("tracking:report", { duringTask: true });
  if (!auth.ok || auth.user.role === "driver") return { ok: false, error: "forbidden" };
  try {
    await endTrip(auth.user.id);
    return { ok: true };
  } catch (error) {
    reportTrackingError("endTrip", error);
    return { ok: false, error: "failed" };
  }
}

/** Closes another account's trip open for more than 3 hours (`trips:close`: Follow-up for its travelers, Applications for Drivers). */
export async function closeLongTrip(tripId: unknown): Promise<{ ok: true } | { ok: false; error: CloseTripError | "forbidden" }> {
  if (!isUuid(tripId)) return { ok: false, error: "invalid" };
  const auth = await authorize("trips:close");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await closeTrip(auth.user.id, tripId, travelerRolesFor(auth.user.role));
  } catch (error) {
    reportTrackingError("closeTrip", error);
    return { ok: false, error: "failed" };
  }
}

/** Whether the signed-in supervisor has an open trip; false when unknown. */
export async function fetchOwnTripActive(): Promise<boolean> {
  const auth = await authorize("tracking:report", { readOnly: true, duringTask: true });
  if (!auth.ok) return false;
  try {
    return await hasActiveTrip(auth.user.id);
  } catch (error) {
    reportTrackingError("ownTrip", error);
    return false;
  }
}

/** Admin live view, polled by the Trips page. */
export async function fetchLiveTracking(): Promise<{ ok: true; data: LiveTracking } | { ok: false; error: "forbidden" | "failed" }> {
  const auth = await authorize("tracking:manage", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadLiveTracking(travelerRolesFor(auth.user.role)) };
  } catch (error) {
    reportTrackingError("live", error);
    return { ok: false, error: "failed" };
  }
}

export type ZoneSaveResult = Readonly<{ ok: true } | { ok: false; error: "invalid" | "notFound" | "forbidden" | "failed" }>;

export async function saveGeofence(input: { type: string; id: string; lat: string; lng: string; radius: string }): Promise<ZoneSaveResult> {
  const auth = await authorize("tracking:geofences");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const parsed = parseZoneInput({
    type: String(input?.type ?? ""), id: String(input?.id ?? ""), lat: String(input?.lat ?? ""), lng: String(input?.lng ?? ""), radius: String(input?.radius ?? ""),
  });
  if (!parsed) return { ok: false, error: "invalid" };
  try {
    return (await saveZone(parsed)) === "saved" ? { ok: true } : { ok: false, error: "notFound" };
  } catch (error) {
    reportTrackingError("saveZone", error);
    return { ok: false, error: "failed" };
  }
}

export async function fetchCardPhotos(cardId: unknown): Promise<{ ok: true; photos: UploadedPhoto[] } | { ok: false; error: "forbidden" | "failed" }> {
  const auth = await authorize("maintenance-photos:upload", { readOnly: true });
  if (!auth.ok || !isUuid(cardId)) return { ok: false, error: "forbidden" };
  try {
    const photos = await listCardPhotos(cardId, auth.user.id, auth.user.role === "developer");
    return photos === null ? { ok: false, error: "forbidden" } : { ok: true, photos };
  } catch (error) {
    reportPhotoError("list", error);
    return { ok: false, error: "failed" };
  }
}

/** Admin trip detail, polled by the detail page. */
export async function fetchTripDetail(userId: unknown): Promise<{ ok: true; data: TripDetail } | { ok: false; error: "forbidden" | "notFound" | "failed" }> {
  const auth = await authorize("tracking:manage", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  try {
    const data = await loadTripDetail(userId, travelerRolesFor(auth.user.role));
    return data ? { ok: true, data } : { ok: false, error: "notFound" };
  } catch (error) {
    reportTrackingError("detail", error);
    return { ok: false, error: "failed" };
  }
}

export async function saveTripNote(userId: unknown, body: unknown): Promise<{ ok: true } | { ok: false; error: "forbidden" | "invalid" | "notFound" | "failed" }> {
  const auth = await authorize("tracking:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  const text = parseNoteBody(body);
  if (text === null) return { ok: false, error: "invalid" };
  try {
    return (await addTripNote(userId, auth.user.id, text, travelerRolesFor(auth.user.role))) === "saved" ? { ok: true } : { ok: false, error: "notFound" };
  } catch (error) {
    reportTrackingError("addNote", error);
    return { ok: false, error: "failed" };
  }
}

/** Recorded route of one trip in a person's movement history (Admin). The trip must belong to `userId`. */
export async function fetchHistoryRoute(userId: unknown, tripId: unknown): Promise<{ ok: true; route: HistoryRoute } | { ok: false; error: "forbidden" | "notFound" | "failed" }> {
  const auth = await authorize("tracking:manage", { readOnly: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(userId) || !isUuid(tripId)) return { ok: false, error: "notFound" };
  try {
    const route = await loadHistoryRoute(userId, tripId, travelerRolesFor(auth.user.role));
    return route ? { ok: true, route } : { ok: false, error: "notFound" };
  } catch (error) {
    reportTrackingError("historyRoute", error);
    return { ok: false, error: "failed" };
  }
}
