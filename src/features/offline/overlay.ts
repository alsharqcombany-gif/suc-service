import type { AssignedTask } from "../assignments/model";
import type { MyTrip } from "../trips/model";
import { NO_HOLDS } from "../work/holds";
import { durationMinutes, type TakenTask, type WorkReport } from "../work/model";
import { needsPerson, type OfflineOp } from "./model";

/**
 * What the pages show while the device knows more than the server's data on the page: the same records, with the
 * work recorded here over them. Nothing here is stored or sent. An operation counts until the page's data was read
 * after the server applied it (`dataAt`), so nothing flickers or shows twice when it is sent.
 */

/** The address of a file on the device; a picture that is still being read is an empty one for a moment. */
export type FileUrls = (opId: string, fileId: string) => string | null;
const EMPTY_PICTURE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
/** Names the operation in the address, as the stored file's own name does: the same photo is recognized either way. */
const addressOf = (op: OfflineOp, file: string, urls: FileUrls, empty: string | null) => { const url = urls(op.id, file); return url ? `${url}#${op.id}` : empty === null ? null : `${empty}#${op.id}`; };
const isLocal = (url: string) => url.startsWith("blob:") || url.startsWith("data:");

/** Operations that change what is shown: not yet in the page's data, and not refused. */
export const shownOps = (ops: readonly OfflineOp[], dataAt: number) => ops.filter((op) => !needsPerson(op) && (op.state !== "synced" || (op.appliedAt ?? 0) > dataAt));

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const iso = (ms: number) => new Date(ms).toISOString();

export type LocalReport = WorkReport & Readonly<{ /** Something of it is on this device only. */ onDevice?: boolean }>;

function withPhoto(urls: readonly string[], op: OfflineOp, files: FileUrls): string[] {
  const address = addressOf(op, op.files[0]?.id ?? "", files, EMPTY_PICTURE)!;
  const at = urls.findIndex((url) => url.includes(op.id));
  if (at < 0) return [...urls, address];
  // The server's own copy, once it is there, or this one again.
  return isLocal(urls[at]) ? urls.map((url, index) => (index === at ? address : url)) : [...urls];
}

/** One task with the work recorded on the device. */
export function overlayReport(report: WorkReport, shown: readonly OfflineOp[], files: FileUrls): LocalReport {
  let next: LocalReport = report;
  for (const op of shown) {
    if (op.entityId !== report.id) continue;
    if (op.state !== "synced" && !next.onDevice) next = { ...next, onDevice: true };
    switch (op.kind) {
      case "work.photo": {
        if (op.payload.phase === "plate") {
          next = { ...next, platePhotoUrls: withPhoto(next.platePhotoUrls ?? [], op, files) };
          break;
        }
        const side = op.payload.phase === "before" ? "beforePhotoUrls" : "afterPhotoUrls";
        const photos = withPhoto(next[side], op, files);
        next = { ...next, [side]: photos, ...(next.photoCounts ? { photoCounts: { ...next.photoCounts, [op.payload.phase === "before" ? "before" : "after"]: Math.max(next.photoCounts[op.payload.phase === "before" ? "before" : "after"], photos.length) } } : {}) };
        break;
      }
      case "work.notes":
        next = { ...next, notes: text(op.payload.notes) };
        break;
      case "work.voice": {
        const file = op.files[0];
        next = file ? { ...next, notes: null, notesVoiceUrl: addressOf(op, file.id, files, null) } : { ...next, notesVoiceUrl: null };
        break;
      }
      case "work.finish": {
        if (next.status !== "in_progress") break;
        const file = op.files[0];
        if (file) next = { ...next, notes: null, notesVoiceUrl: addressOf(op, file.id, files, null) };
        else if (op.payload.removeVoice === true) next = { ...next, notesVoiceUrl: null };
        next = {
          ...next, status: op.result?.status === "recorded" ? "recorded" : "pending", notes: text(op.payload.notes) ?? next.notes,
          completedAt: iso(op.capturedAt), durationMinutes: durationMinutes(next.startedAt ?? iso(op.capturedAt), op.capturedAt, next.holds.minutes * 60_000),
        };
        break;
      }
      case "work.fault":
        if (op.view?.transfer === true && next.status === "in_progress") next = { ...next, status: "cancelled", transferred: true };
        break;
    }
  }
  return next;
}

/** The day's tasks that keep a vehicle from the same task again, with those started on the device and without those given up here. */
export function overlayTaken(taken: readonly TakenTask[], shown: readonly OfflineOp[]): TakenTask[] {
  const givenUp = new Set(shown.filter((op) => op.kind === "work.fault" && op.view?.transfer === true).map((op) => op.entityId));
  const here = shown.flatMap((op): TakenTask[] => {
    const plate = op.kind === "work.start" ? text(op.view?.vehicle) : null;
    const taskType = text(op.payload.taskType);
    return op.entityId && plate && taskType ? [{ id: op.entityId, plate, taskType, at: iso(op.capturedAt) }] : [];
  });
  return [...taken, ...here].filter((task) => !givenUp.has(task.id));
}

/** A task that was started on the device: what its form knew about it. */
function startedHere(op: OfflineOp, files: FileUrls): WorkReport {
  const view = (op.view ?? {}) as Partial<Pick<WorkReport, "minPhotos" | "taskTypeNames" | "allottedMinutes" | "vehicle" | "participants" | "readingRule">>;
  const readings = op.payload.readings as Record<string, string> | undefined;
  const voice = op.files.find((file) => file.field === "voice");
  return {
    id: op.entityId!, workerId: op.userId, title: voice ? null : text(op.payload.title), taskType: String(op.payload.taskType), minPhotos: view.minPhotos ?? { before: 0, after: 0 }, taskTypeNames: view.taskTypeNames ?? null,
    startedAt: iso(op.capturedAt), durationMinutes: null, allottedMinutes: view.allottedMinutes ?? null, completedAt: null, notes: null, vehicle: view.vehicle ?? null, status: "in_progress",
    reviewNote: null, followupRating: null, followupStars: null, reviewedBy: null, reviewedAt: null, createdAt: iso(op.capturedAt), beforePhotoUrls: [], afterPhotoUrls: [],
    participants: view.participants ?? [], carWashParticipants: [], voiceUrl: voice ? addressOf(op, voice.id, files, null) : null, notesVoiceUrl: null, inspection: null,
    ...(view.readingRule ? { readingRule: view.readingRule, readings: { before: readings ?? {} } as WorkReport["readings"] } : {}), interrupts: null, holds: NO_HOLDS,
  };
}

/** The person's tasks, newest first, with those started and changed on the device. */
export function overlayReports(reports: readonly WorkReport[], shown: readonly OfflineOp[], files: FileUrls): LocalReport[] {
  const known = new Set(reports.map((report) => report.id));
  const started = shown.filter((op) => op.kind === "work.start" && op.entityId !== null && !known.has(op.entityId)).sort((a, b) => b.seq - a.seq).map((op) => startedHere(op, files));
  return [...started, ...reports].map((report) => overlayReport(report, shown, files));
}

export type LocalTrip = MyTrip & Readonly<{ onDevice?: boolean }>;

/** " · TR-12"; nothing for a trip the server has not numbered yet. */
export const tripNumber = (trip: Pick<MyTrip, "number">) => (trip.number > 0 ? ` · TR-${trip.number}` : "");

/** A trip that was started on the device has no number yet: 0. */
function tripStartedHere(op: OfflineOp, files: FileUrls): MyTrip {
  const view = (op.view ?? {}) as Partial<Pick<MyTrip, "plate" | "vehicleId" | "destination" | "cardNumber" | "origin">>;
  const odometer = Number(op.payload.odometer);
  const voice = op.files.find((file) => file.field === "voice");
  return {
    id: op.entityId!, number: 0, travelerId: op.userId, traveler: "", isMine: true, vehicleId: view.vehicleId ?? null, plate: view.plate ?? null, vehicleDescription: null, vehicleStatus: null,
    cardId: text(op.payload.cardId), cardNumber: view.cardNumber ?? null, origin: view.origin ?? null, destination: view.destination ?? null, branchId: op.branchId, branchName: null,
    startedAt: iso(op.capturedAt), endedAt: null, expectedArrivalAt: null, startOdometerKm: op.payload.odometer && Number.isFinite(odometer) ? odometer : null, endOdometerKm: null, assignedTaskId: text(op.payload.taskId),
    purpose: (text(op.payload.purpose) as MyTrip["purpose"]) ?? null, purposeNote: text(op.payload.purposeNote), purposeVoiceUrl: voice ? addressOf(op, voice.id, files, null) : null, status: "active", remainingM: null, speedMps: null, estimatedArrivalAt: null,
  };
}

export type TripsShown = Readonly<{ page: Readonly<{ items: MyTrip[]; hasMore: boolean; cursor: string | null }>; open: MyTrip[]; ended: number; activeTripId: string | null }>;

/** The person's trips with those started and ended on the device; the same object when nothing here changes them. */
export function overlayTrips<T extends TripsShown>(data: T, shown: readonly OfflineOp[], userId: string, files: FileUrls): T {
  const starts = shown.filter((op) => op.kind === "trip.start" && op.entityId !== null).sort((a, b) => b.seq - a.seq);
  const ends = new Map(shown.filter((op) => op.kind === "trip.end").map((op) => [op.entityId, op]));
  if (starts.length === 0 && ends.size === 0) return data;
  const known = new Set([...data.open, ...data.page.items].map((trip) => trip.id));
  const waiting = new Set(shown.filter((op) => op.state !== "synced" && op.kind.startsWith("trip.")).map((op) => op.entityId));
  const change = (trip: MyTrip): LocalTrip => {
    const end = trip.endedAt === null ? ends.get(trip.id) : undefined;
    const odometer = Number(end?.payload.odometer);
    const ended: MyTrip = end ? { ...trip, endedAt: iso(end.capturedAt), status: "completed", endOdometerKm: end.payload.odometer && Number.isFinite(odometer) ? odometer : trip.endOdometerKm } : trip;
    return waiting.has(trip.id) ? { ...ended, onDevice: true } : ended;
  };
  const listed = new Set(data.page.items.map((trip) => trip.id));
  // A list of ended trips gets the one that ended here.
  const endedHere = data.open.filter((trip) => ends.has(trip.id) && !listed.has(trip.id));
  const items = [...starts.filter((op) => !known.has(op.entityId!)).map((op) => tripStartedHere(op, files)), ...endedHere, ...data.page.items].map(change);
  const openBefore = [...items.filter((trip) => !data.open.some((open) => open.id === trip.id) && !known.has(trip.id)), ...data.open.map(change)];
  const open = openBefore.filter((trip) => trip.endedAt === null);
  const mine = open.find((trip) => trip.id === data.activeTripId) ?? open.find((trip) => trip.travelerId === userId) ?? null;
  return { ...data, page: { ...data.page, items }, open, ended: data.ended + openBefore.length - open.length, activeTripId: mine?.id ?? null };
}

/** Tasks assigned to the person, moved on as they did on the device. */
export function overlayAssignments(tasks: readonly AssignedTask[], shown: readonly OfflineOp[], name: string): AssignedTask[] {
  return tasks.map((task) => shown.reduce<AssignedTask>((next, op) => {
    // Starting the trip of a new task starts the task, on the server too.
    const starts = op.kind === "trip.start" && op.payload.taskId === task.id;
    if (!starts && (op.kind !== "assigned.advance" || op.entityId !== task.id)) return next;
    if (next.status === "new" && (starts || op.payload.from === "new")) return { ...next, status: "in_progress", startedAt: iso(op.capturedAt), startedBy: name, startedById: op.userId };
    if (next.status === "in_progress" && op.payload.from === "in_progress" && !starts) return { ...next, status: "completed", completedAt: iso(op.capturedAt), completedBy: name };
    return next;
  }, task));
}
