/**
 * Offline work (2026-12-27): what the device records and the server applies. Pure, shared by both sides.
 *
 * An operation is one thing a person did (started a task, took a photo, ended a trip). It is kept on the device
 * first, with an id made there, and then sent; the server answers the same id the same way however often it arrives.
 */

export const OP_KINDS = [
  "work.start", "work.photo", "work.notes", "work.voice", "work.finish", "work.fault", "work.faultPhoto",
  "assigned.advance",
  "trip.start", "trip.points", "trip.end",
  "note.save", "appeal.submit",
  "card.create", "card.update", "card.stage", "card.inspection", "card.addTask", "card.completeTask", "card.photo", "card.extension",
  "wallet.spend", "wallet.classify",
  "inventory.item", "inventory.move",
  "chat.send", "support.create", "support.reply",
  "page.save",
] as const;
export type OpKind = (typeof OP_KINDS)[number];
export const isOpKind = (value: unknown): value is OpKind => (OP_KINDS as readonly unknown[]).includes(value);

/** What is stored. `pending`: to be sent (again); `attention`: the server refused it and a person has to decide. */
export const OP_STATES = ["pending", "syncing", "synced", "failed", "conflict", "attention"] as const;
export type OpState = (typeof OP_STATES)[number];

/** What is shown. `draft` is an unfinished form; `saved` is on this device only, with no connection. */
export type OpStatus = "draft" | "saved" | "pending" | "syncing" | "uploading" | "synced" | "failed" | "conflict" | "attention";

export type OpFile = Readonly<{ id: string; field: string; name: string; type: string; size: number }>;

export type OfflineOp = Readonly<{
  id: string;
  /** Order on this device. */
  seq: number;
  userId: string;
  role: string | null;
  branchId: string | null;
  kind: OpKind;
  /** The record it is about: a task, a trip, a card. A record created offline already has its final id. */
  entityId: string | null;
  payload: Readonly<Record<string, unknown>>;
  files: readonly OpFile[];
  /** Operations it is meaningless without: the start of a task for its photos. Removed with them. */
  needs: readonly string[];
  /** Operations that only have to go first: ending one task before starting the next. */
  after: readonly string[];
  /** A few words naming it in the list: the plate, the task's type, the first words of a note. */
  label: string | null;
  /** What the page shows for it until the server's own data arrives. Never sent. */
  view?: Readonly<Record<string, unknown>>;
  /** Device time. */
  capturedAt: number;
  state: OpState;
  attempts: number;
  nextAttemptAt: number;
  error: string | null;
  /** The server's answer, and its time when the operation was applied. */
  result: Readonly<Record<string, unknown>> | null;
  appliedAt: number | null;
  syncedAt: number | null;
  /** The person confirmed that it is still wanted (it was older than `MAX_AGE_MS`). */
  confirmed?: boolean;
  /** The photos themselves were removed from the device after they were safely on the server. */
  filesDropped?: boolean;
}>;

export function opStatus(op: Pick<OfflineOp, "state" | "files">, online: boolean): OpStatus {
  if (op.state === "pending") return online ? "pending" : "saved";
  if (op.state === "syncing") return op.files.length > 0 ? "uploading" : "syncing";
  return op.state;
}

/** Not on the server yet. These are never removed by the app itself. */
export const isUnsent = (op: Pick<OfflineOp, "state">) => op.state !== "synced";
/** Waits for a person: nothing is sent until they decide. */
export const needsPerson = (op: Pick<OfflineOp, "state">) => op.state === "conflict" || op.state === "attention";

/** What is sent for one operation; its files follow as form fields named `fileField(op.id, file)`. */
export type WireOp = Pick<OfflineOp, "id" | "userId" | "branchId" | "role" | "kind" | "entityId" | "payload" | "needs" | "capturedAt" | "confirmed"> & Readonly<{ /** How many files belong to it: fewer in the request is a broken upload, not an operation without photos. */ fileCount: number }>;
export const fileField = (opId: string, field: string) => `${opId}/${field}`;
export const MAX_WIRE_OPS = 10;

// ── The server's answer ─────────────────────────────────────────────────────

/**
 * `applied`: stored (now or by an earlier request). `retry`: the server could not, try later. `wait`: not possible
 * right now (a task is active), try later without counting it as a failure. `conflict`: the record is no longer what
 * the person saw. `rejected`: the rules refuse it. `skipped`: an operation it needs was not applied.
 */
export type OpAnswer = Readonly<{
  id: string;
  status: "applied" | "retry" | "wait" | "conflict" | "rejected" | "skipped";
  error?: string;
  result?: Record<string, unknown>;
  at?: number;
}>;

/** Somebody or something changed the record meanwhile: the person chooses, nothing is overwritten. */
const CONFLICTS = new Set([
  // Tasks and faults
  "alreadyActive", "duplicateTask", "notActive", "notFound", "onHold", "odometerLower", "otherBranch", "wrongVehicle", "invalidVehicle", "invalidParticipants", "invalidTaskType",
  "alreadyReported", "linked", "alreadyReviewed",
  // Assigned tasks
  "alreadyMoved", "offerExpired", "acceptFirst", "notYet", "shiftNotStarted", "cardClosed",
  // Trips
  "noTrip", "tripClosed", "odometerBelowLast", "plateOtherBranch", "vehicle", "card", "task", "destination", "noGeofence",
  // Maintenance cards and extensions
  "stale", "not_found", "invalid_transition", "open_card_exists", "cardNotFound", "cardOtherBranch", "tasks_incomplete", "workshop", "fault_type",
  "pending", "closed", "resolved", "decided", "superseded", "no_due", "invalid_due",
  // Bank account, inventory, support, appeals
  "already_requested", "notOpen", "notTeamMember", "invalidAssignee", "invalidBackup",
  "reversed", "alreadyReversed", "notSpending", "insufficientStock", "duplicateItem", "invalidItem", "invalidCard", "conflict", "alreadyAppealed",
  // The operation itself
  "branchChanged", "tooOld",
]);

/** How an error of the app's own functions is treated when the operation arrives later than it was recorded. */
export function answerFor(error: string): "retry" | "wait" | "conflict" | "rejected" {
  if (error === "failed" || error === "unavailable") return "retry";
  if (error === "activeTask" || error === "messagesClosed") return "wait";
  return CONFLICTS.has(error) ? "conflict" : "rejected";
}

// ── Sending again ───────────────────────────────────────────────────────────

const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;
/** Failures of the server itself (not of the connection) before the person is told. */
export const FAILED_AFTER = 3;

/** Doubles from 5 seconds to 5 minutes, spread out so that many devices do not return at the same moment. */
export function retryDelay(attempts: number, random: number = Math.random()): number {
  const base = Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, attempts - 1), MAX_RETRY_MS);
  return Math.round(base * (0.75 + random * 0.5));
}

export type BatchLimits = Readonly<{ ops: number; bytes: number }>;
/** Below the 4.5 MB a request may have on the hosting platform. One larger photo is sent alone. */
export const FULL_BATCH: BatchLimits = { ops: 10, bytes: 3_500_000 };
export const SMALL_BATCH: BatchLimits = { ops: 1, bytes: 3_500_000 };

const sizeOf = (op: OfflineOp) => 1_000 + op.files.reduce((sum, file) => sum + file.size, 0);

// ── One task after another ──────────────────────────────────────────────────

/** A task, a trip or a maintenance card with everything done to it. */
export type JobKind = "task" | "trip" | "card";
/** Which one an operation belongs to; null for what stands on its own (a message, a note). */
export function jobOf(op: Pick<OfflineOp, "id" | "kind" | "entityId" | "payload">): Readonly<{ key: string; kind: JobKind }> | null {
  const of = (kind: JobKind, id: unknown) => (typeof id === "string" ? { key: `${kind}:${id}`, kind } : null);
  if (op.kind.startsWith("work.") || op.kind === "assigned.advance") return of("task", op.entityId);
  if (op.kind.startsWith("trip.")) return of("trip", op.entityId);
  if (op.kind.startsWith("card.")) return of("card", op.kind === "card.create" ? op.id : op.payload.cardOp ?? op.payload.cardId);
  return null;
}

/** What makes a task, trip or card worth naming when it is uploaded: not one more photo of it, or the road of a trip still under way. */
const NAMED: readonly OpKind[] = ["work.start", "work.finish", "work.fault", "assigned.advance", "trip.start", "trip.end", "card.create"];
/** The tasks, trips and cards that wait on the device, in the order they were done. */
export function waitingJobs(ops: readonly OfflineOp[]): string[] {
  const keys = ops.filter((op) => isUnsent(op) && NAMED.includes(op.kind)).sort((a, b) => a.seq - b.seq).map((op) => jobOf(op)?.key);
  return [...new Set(keys.filter((key) => key !== undefined))];
}

export type UploadJob = Readonly<{
  key: string;
  kind: JobKind;
  /** Its place among those of its kind: "task 1 of 2". */
  number: number;
  total: number;
  label: string | null;
  photos: number;
  photosSent: number;
  /** `stopped`: a person has to decide something about it first. */
  state: "waiting" | "sending" | "done" | "stopped";
}>;

/** How far each of these tasks, trips and cards is (`jobs`: as `waitingJobs` gave them). One removed from the device is left out. */
export function uploadJobs(ops: readonly OfflineOp[], jobs: readonly string[]): UploadJob[] {
  const found = jobs.flatMap((key) => {
    const mine = ops.filter((op) => jobOf(op)?.key === key).sort((a, b) => a.seq - b.seq);
    if (mine.length === 0) return [];
    const photos = mine.filter((op) => op.files.length > 0 && op.kind.endsWith("hoto"));
    const state = !mine.some(isUnsent) ? "done" as const : mine.some(needsPerson) ? "stopped" as const : mine.some((op) => op.state === "syncing") ? "sending" as const : "waiting" as const;
    return [{ key, kind: jobOf(mine[0])!.kind, label: mine.find((op) => op.label)?.label ?? null, photos: photos.length, photosSent: photos.filter((op) => !isUnsent(op)).length, state }];
  });
  return found.map((job) => {
    const alike = found.filter((other) => other.kind === job.kind);
    return { ...job, number: alike.indexOf(job) + 1, total: alike.length };
  });
}

/**
 * The next operations to send: due, in the order they were made, each after everything it needs (on the server
 * already, or earlier in the same batch). Small ones go before photos, in a request of
 * their own: whether a task may start is known at once, not when its photos have been sent.
 * An operation no longer on the device was sent long ago: only sent ones are ever removed without what depends on them.
 * `jobs`: tasks, trips and cards done without a connection. They go one at a time, each whole with its photos before the
 * next (user request 2026-12-31); one that has to wait for something does not hold up the others.
 */
export function pickBatch(ops: readonly OfflineOp[], now: number, limits: BatchLimits = FULL_BATCH, jobs: readonly string[] = []): OfflineOp[] {
  const byId = new Map(ops.map((op) => [op.id, op]));
  const due = ops.filter((op) => (op.state === "pending" || op.state === "failed") && op.nextAttemptAt <= now).sort((a, b) => a.seq - b.seq);
  const batch: OfflineOp[] = [];
  const taken = new Set<string>();
  let bytes = 0;
  const ready = (op: OfflineOp) => [...op.needs, ...op.after].every((id) => taken.has(id) || (byId.get(id)?.state ?? "synced") === "synced");
  const keyOf = (op: OfflineOp) => { const key = jobOf(op)?.key; return key !== undefined && jobs.includes(key) ? key : null; };
  const current = jobs.find((key) => due.some((op) => keyOf(op) === key && ready(op))) ?? null;
  /** Of the job being sent, or of none: a message does not wait for the photos of a task, its own photos do. */
  const turn = (op: OfflineOp) => { const key = keyOf(op); return key === current || (key === null && op.files.length === 0); };
  for (const files of [false, true]) {
    if (batch.length > 0) break;
    for (let added = true; added && batch.length < limits.ops;) {
      added = false;
      for (const op of due) {
        if (batch.length >= limits.ops) break;
        if (taken.has(op.id) || op.files.length > 0 !== files || !turn(op) || !ready(op)) continue;
        if (batch.length > 0 && bytes + sizeOf(op) > limits.bytes) continue;
        batch.push(op);
        taken.add(op.id);
        bytes += sizeOf(op);
        added = true;
      }
    }
  }
  return batch;
}

/** When something should be tried again by itself; null: nothing waits for time to pass. */
export function nextDue(ops: readonly OfflineOp[]): number | null {
  const byId = new Map(ops.map((op) => [op.id, op]));
  const times = ops
    .filter((op) => (op.state === "pending" || op.state === "failed") && [...op.needs, ...op.after].every((id) => (byId.get(id)?.state ?? "synced") === "synced"))
    .map((op) => op.nextAttemptAt);
  return times.length > 0 ? Math.min(...times) : null;
}

/** The operation and everything that cannot be sent without it. */
export function withDependents(ops: readonly OfflineOp[], id: string): OfflineOp[] {
  const chosen = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const op of ops) {
      if (!chosen.has(op.id) && isUnsent(op) && op.needs.some((need) => chosen.has(need))) {
        chosen.add(op.id);
        grew = true;
      }
    }
  }
  return ops.filter((op) => chosen.has(op.id));
}

/** The operations that hold this one back, first one first. */
export function blockedBy(ops: readonly OfflineOp[], op: OfflineOp): OfflineOp[] {
  return ops.filter((other) => (op.needs.includes(other.id) || op.after.includes(other.id)) && isUnsent(other)).sort((a, b) => a.seq - b.seq);
}

export type SyncCounts = Readonly<{ waiting: number; files: number; syncing: number; synced: number; failed: number; person: number }>;

export function countOps(ops: readonly OfflineOp[]): SyncCounts {
  const unsent = ops.filter(isUnsent);
  return {
    waiting: unsent.length,
    files: unsent.reduce((sum, op) => sum + op.files.length, 0),
    syncing: unsent.filter((op) => op.state === "syncing").length,
    synced: ops.length - unsent.length,
    failed: unsent.filter((op) => op.state === "failed").length,
    person: unsent.filter(needsPerson).length,
  };
}

// ── What goes before what ───────────────────────────────────────────────────

const ofTask = (kind: OpKind) => kind.startsWith("work.");
const isCard = (kind: OpKind) => kind.startsWith("card.");
/** Only one task or trip runs at a time, so one begins on the server after the earlier one ended there. */
const BEGINS: readonly OpKind[] = ["work.start", "trip.start", "assigned.advance"];
const ENDS: readonly OpKind[] = ["work.finish", "work.fault", "trip.end", "assigned.advance"];

/** Which unsent operations a new one needs, and which only have to go first. */
export function orderOf(op: Pick<OfflineOp, "kind" | "entityId" | "payload">, ops: readonly OfflineOp[]): { needs: string[]; after: string[] } {
  const open = ops.filter(isUnsent);
  const same = open.filter((other) => op.entityId !== null && other.entityId === op.entityId);
  const needs = new Set<string>();
  const after = new Set<string>();
  const add = (set: Set<string>, list: readonly OfflineOp[]) => list.forEach((other) => set.add(other.id));

  if (ofTask(op.kind) && op.kind !== "work.start") add(needs, same.filter((other) => other.kind === "work.start"));
  if (op.kind === "work.faultPhoto") add(needs, same.filter((other) => other.kind === "work.fault"));
  // Notes replace one another in the order they were written; a finish or a fault closes the task to anything later.
  if (op.kind === "work.finish" || op.kind === "work.fault") add(after, same.filter((other) => ofTask(other.kind)));
  if (op.kind === "work.notes" || op.kind === "work.voice") add(after, same.filter((other) => other.kind === "work.notes" || other.kind === "work.voice"));
  if (op.kind === "trip.points" || op.kind === "trip.end") add(needs, same.filter((other) => other.kind === "trip.start"));
  if (op.kind === "trip.end") add(after, same.filter((other) => other.kind === "trip.points"));
  if (op.kind === "assigned.advance") add(needs, same.filter((other) => other.kind === "assigned.advance"));
  if (BEGINS.includes(op.kind)) add(after, open.filter((other) => ENDS.includes(other.kind) && other.entityId !== op.entityId));
  if (op.kind === "trip.start" && typeof op.payload.taskId === "string") add(after, open.filter((other) => other.kind === "assigned.advance" && other.entityId === op.payload.taskId));
  if (isCard(op.kind) && op.kind !== "card.create") {
    const card = op.payload.cardOp ?? op.payload.cardId;
    add(needs, open.filter((other) => other.kind === "card.create" && other.id === op.payload.cardOp));
    // Edits of one card in the order they were made; photos do not wait for them.
    if (op.kind !== "card.photo") add(after, open.filter((other) => isCard(other.kind) && other.kind !== "card.create" && other.kind !== "card.photo" && (other.payload.cardOp ?? other.payload.cardId) === card));
  }
  if (op.kind === "inventory.move") add(needs, open.filter((other) => other.kind === "inventory.item" && other.payload.create === true && other.entityId === op.payload.itemId));
  if (op.kind === "inventory.item") add(after, same.filter((other) => other.kind === "inventory.item"));
  // Messages of one conversation arrive in the order they were written.
  if (op.kind === "chat.send") add(after, open.filter((other) => other.kind === "chat.send" && (other.payload.contactId ?? other.payload.groupId) === (op.payload.contactId ?? op.payload.groupId)));
  // Changes of one record in the order they were made.
  if (op.kind === "page.save") add(after, same.filter((other) => other.kind === "page.save"));
  for (const id of needs) after.delete(id);
  return { needs: [...needs], after: [...after] };
}

/** Kinds where only the latest counts: an unsent earlier one is replaced instead of sent as well. */
export const REPLACES: readonly OpKind[] = ["work.notes"];

// ── Time ────────────────────────────────────────────────────────────────────

/** An operation that arrives sooner than this was made with a connection: the server's own time is used, as always. */
export const LIVE_WITHIN_MS = 2 * 60_000;
/** Older than this it is applied only after the person confirms it. */
export const MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/**
 * When the person did it, on the server's clock. Both `capturedAt` and `sentAt` are device times, so a clock that is
 * wrong by hours cancels out; a time in the future is not possible.
 */
export function eventTimeOf(capturedAt: number, sentAt: number, now: number): Readonly<{ at: number; late: boolean }> {
  const age = Math.max(0, sentAt - capturedAt);
  return age < LIVE_WITHIN_MS ? { at: now, late: false } : { at: now - age, late: true };
}

// ── What stays on the device ────────────────────────────────────────────────

/** Copies of what is on the server already: photos a day, the entry in the list three days. Unsent work: always. */
export const KEEP_FILES_MS = 24 * 60 * 60_000;
export const KEEP_OPS_MS = 3 * 24 * 60 * 60_000;

export type StorageLevel = "ok" | "low" | "full";
/** Room for about 20 more photos is little; for about 5, none to speak of. */
export function storageLevel(usage: number | undefined, quota: number | undefined): StorageLevel {
  if (!quota || usage === undefined) return "ok";
  const free = quota - usage;
  return free < 5_000_000 ? "full" : free < 20_000_000 || usage / quota > 0.9 ? "low" : "ok";
}
