"use client";

import { TRACKING_CONFIG } from "@/features/tracking/config";
import { FAILED_AFTER, fileField, FULL_BATCH, isUnsent, needsPerson, nextDue, pickBatch, retryDelay, SMALL_BATCH, uploadJobs, waitingJobs, type OfflineOp, type OpAnswer, type StorageLevel, type UploadJob, type WireOp } from "../model";
import { checkConnection, connectionFailed, connectionWorks, isOnline, onConnection, watchConnection } from "./connection";
import * as db from "./db";

/**
 * Sends what is stored on the device, by itself: when the app opens or comes to the front, when the connection
 * returns, when something new is saved, when a retry is due, and when the person asks. One tab sends at a time.
 * The server applies each operation once, so sending again after a lost answer is always safe.
 */

/** Why sending waits for something other than the connection. */
export type Pause = "signIn" | "noAccess" | "off" | null;
export type OfflineState = Readonly<{
  /** The device store was read. */
  ready: boolean;
  online: boolean;
  running: boolean;
  pause: Pause;
  ops: readonly OfflineOp[];
  storage: StorageLevel;
  /** The device store cannot be used (a private window, a blocked database). */
  broken: boolean;
  lastSyncAt: number | null;
  /** The task, trip or card done without a connection that is being sent now. */
  uploading: UploadJob | null;
  /** The one that has just arrived: said for a moment. */
  uploaded: UploadJob | null;
}>;

const INITIAL: OfflineState = { ready: false, online: true, running: false, pause: null, ops: [], storage: "ok", broken: false, lastSyncAt: null, uploading: null, uploaded: null };
let state: OfflineState = INITIAL;
let owner: db.Owner | null = null;
let keeping = false;
let channel: BroadcastChannel | null = null;
let users = 0;
let stop: (() => void) | null = null;
const listeners = new Set<() => void>();
/** Told when operations were applied: the pages read their data again. */
const appliedListeners = new Set<(ops: readonly OfflineOp[]) => void>();

export const getOfflineState = () => state;
export const getServerOfflineState = () => INITIAL;
export function subscribeOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function onApplied(listener: (ops: readonly OfflineOp[]) => void): () => void {
  appliedListeners.add(listener);
  return () => { appliedListeners.delete(listener); };
}
export const offlineOwner = () => owner;
/** Whose work and pages this device keeps; null where offline work is off, or only being sent (`drain`). */
export const keeper = (): string | null => (keeping ? owner?.userId ?? null : null);

function set(patch: Partial<OfflineState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

async function reload(tell = true): Promise<void> {
  const current = owner;
  if (!current) return;
  try {
    const ops = await db.readOps(current.userId);
    if (owner !== current) return;
    set({ ops, ready: true, broken: false });
    followJobs();
  } catch {
    set({ ready: true, broken: true });
  }
  if (tell) channel?.postMessage({ type: "changed" });
}

// ── What was done without a connection, one after another ───────────────────

const SAID_MS = 5_000;
/** With another one waiting to be said. */
const SAID_SHORT_MS = 2_500;
/** Work older than this when the app opens was left from before. */
const LEFT_MS = 30_000;
/** Tasks, trips and cards that waited for the connection, in order. What is done with a connection is sent without a word (user request 2026-12-29). */
let jobs: string[] = [];
let said = new Set<string>();
let toSay: UploadJob[] = [];
let saying: number | undefined;

/** Kept in the tab: a page loaded again in the middle goes on from "2 of 2". */
const JOBS_KEY = "suc-uploads";
function rememberJobs() {
  try {
    if (jobs.length === 0) window.sessionStorage.removeItem(JOBS_KEY);
    else window.sessionStorage.setItem(JOBS_KEY, JSON.stringify({ userId: owner?.userId, jobs, said: [...said] }));
  } catch { /* Only the numbers start again. */ }
}
function recallJobs(userId: string) {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(JOBS_KEY) ?? "null") as { userId?: string; jobs?: string[]; said?: string[] } | null;
    if (kept?.userId !== userId || !Array.isArray(kept.jobs) || !Array.isArray(kept.said)) return;
    jobs = kept.jobs;
    said = new Set(kept.said);
  } catch { /* As above. */ }
}

/** The connection has just returned: sending begins in a moment. */
let jobsAt = 0;
const BEGINS_WITHIN_MS = 3_000;
/**
 * Work done without a connection is being sent. Meanwhile the server has it only in part (a task begun, not finished):
 * the page stays as the device shows it, and is read again once all of it has arrived.
 */
export const sendingJobs = () => state.uploading !== null && isOnline() && !state.pause && (running || Date.now() - jobsAt < BEGINS_WITHIN_MS);

function addJobs(ops: readonly OfflineOp[]) {
  jobsAt = Date.now();
  jobs = [...new Set([...jobs, ...waitingJobs(ops)])];
  rememberJobs();
  followJobs();
}

function followJobs() {
  if (jobs.length === 0) return;
  const now = uploadJobs(state.ops, jobs);
  for (const job of now) {
    if (job.state !== "done" || said.has(job.key)) continue;
    said.add(job.key);
    toSay.push(job);
    rememberJobs();
  }
  set({ uploading: now.find((job) => job.state === "sending") ?? now.find((job) => job.state === "waiting") ?? null });
  if (saying === undefined) sayNext();
}

function sayNext() {
  const job = toSay.shift() ?? null;
  if (job || state.uploaded) set({ uploaded: job });
  saying = job ? window.setTimeout(sayNext, toSay.length > 0 ? SAID_SHORT_MS : SAID_MS) : undefined;
  // All of them arrived and were said: the next time without a connection counts from one again.
  if (!job && !state.uploading) { forgetJobs(); rememberJobs(); }
}

function forgetJobs() {
  window.clearTimeout(saying);
  saying = undefined;
  jobs = [];
  said = new Set();
  toSay = [];
}

/** The disk refused something: said until something fits again, whatever the browser estimates. */
let refused = false;
async function checkStorage() {
  const { level } = await db.storageState();
  set({ storage: refused ? "full" : level });
}

/** Starts for the signed-in account; pages of the same account share it. Returns what ends this page's use. */
export function startOffline(next: db.Owner, keep: boolean): () => void {
  users += 1;
  keeping = keep;
  if (owner?.userId !== next.userId) {
    stop?.();
    forgetJobs();
    state = INITIAL;
    owner = next;
    stop = begin(next);
  } else {
    owner = next;
  }
  return () => {
    users -= 1;
    // The next page of the app takes over at once; only a really closed app stops.
    window.setTimeout(() => { if (users === 0) { stop?.(); stop = null; owner = null; } }, 1_000);
  };
}

function begin(current: db.Owner): () => void {
  const stops: (() => void)[] = [watchConnection()];
  if (typeof BroadcastChannel === "function") {
    channel = new BroadcastChannel(`suc-offline:${current.userId}`);
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "changed") void reload(false);
      if (event.data?.type === "kick") kick();
    };
    stops.push(() => { channel?.close(); channel = null; });
  }
  stops.push(onConnection((online) => {
    set({ online });
    if (!online) return;
    addJobs(state.ops);
    void syncNow();
  }));
  const front = () => { if (document.visibilityState === "visible") kick(); };
  document.addEventListener("visibilitychange", front);
  window.addEventListener("pageshow", front);
  stops.push(() => {
    document.removeEventListener("visibilitychange", front);
    window.removeEventListener("pageshow", front);
    window.clearTimeout(timer);
  });
  set({ online: isOnline() });
  void (async () => {
    await db.tidyUp(current.userId).catch(() => {});
    await reload(false);
    await checkStorage();
    if (state.ops.some(isUnsent)) void db.keepStorage();
    recallJobs(current.userId);
    addJobs(state.ops.filter((op) => op.capturedAt < Date.now() - LEFT_MS));
    kick();
  })();
  return () => stops.forEach((end) => end());
}

// ── Saving ──────────────────────────────────────────────────────────────────

export type SaveResult =
  | Readonly<{ state: "synced"; op: OfflineOp; result: Readonly<Record<string, unknown>> }>
  /** Stored on the device; it goes when it can. */
  | Readonly<{ state: "saved"; op: OfflineOp }>
  /** The server refused it while the person is still on the form: nothing was kept, the form still has everything. */
  | Readonly<{ state: "refused"; error: string; details: Readonly<Record<string, unknown>> | null }>
  | Readonly<{ state: "full" | "broken" }>;
/** `onStored`: called once it is safe on the device, before the server is asked. `draft`: the unfinished form this completes.
 * `onForm`: for a form that closes before the answer: whether it can still show a refusal. */
export type SaveOptions = Readonly<{ waitMs?: number; onStored?: () => void; draft?: db.DraftKey; onForm?: () => boolean }>;

/**
 * Stores what a person did, then sends it. With a connection the answer is the server's own; without one, or when it
 * takes too long, it is `saved` on the device. The first operation is the one that is answered; the others (its
 * photos) need it and follow by themselves.
 */
export async function saveOps(items: readonly db.NewOp[], { waitMs = 20_000, onStored, draft, onForm }: SaveOptions = {}): Promise<SaveResult> {
  const current = owner;
  if (!current) return { state: "broken" };
  let added: OfflineOp[];
  const unfinished = draft ? await db.readDraft(current.userId, draft).catch(() => null) : null;
  try {
    added = await db.addOps(current, items, draft);
  } catch (error) {
    if (!(error instanceof db.StorageFullError)) return { state: "broken" };
    // Copies of photos that are on the server already make room first.
    if (await db.freeSpace(current.userId).catch(() => 0) === 0) { refused = true; set({ storage: "full" }); return { state: "full" }; }
    try {
      added = await db.addOps(current, items, draft);
    } catch {
      refused = true;
      set({ storage: "full" });
      return { state: "full" };
    }
  }
  void db.keepStorage();
  if (refused || items.some((item) => (item.files ?? []).length > 0)) { refused = false; void checkStorage(); }
  await reload();
  onStored?.();
  const first = added[0];
  if (!isOnline() || state.pause) return { state: "saved", op: first };
  kick();
  const size = first.files.reduce((sum, file) => sum + file.size, 0);
  const answered = await settled(first.id, waitMs + size / 50);
  if (!answered || !isUnsent(answered)) return answered ? { state: "synced", op: answered, result: answered.result ?? {} } : { state: "saved", op: first };
  if (!needsPerson(answered)) return { state: "saved", op: answered };
  // Nobody is on the form any more, or more was done since: it waits for the person's decision, nothing is dropped.
  if (onForm && (!onForm() || state.ops.some((op) => op.entityId === first.entityId && op.seq > first.seq && !added.some((item) => item.id === op.id)))) return { state: "saved", op: answered };
  await db.discardOp(current.userId, first.id);
  if (draft && unfinished) await db.saveDraft(current.userId, draft, unfinished.value, unfinished.files).catch(() => {});
  await reload();
  return { state: "refused", error: answered.error ?? "failed", details: answered.result };
}

/** The operation once it is sent, refused, or given up for now; null when that takes too long. */
function settled(id: string, waitMs: number): Promise<OfflineOp | null> {
  return new Promise((resolve) => {
    const finish = (op: OfflineOp | null) => { window.clearTimeout(limit); unsubscribe(); resolve(op); };
    const look = () => {
      const op = state.ops.find((item) => item.id === id);
      if (!op) return finish(null);
      if (op.state !== "pending" && op.state !== "syncing") return finish(op);
      if (!isOnline() || state.pause || (op.state === "pending" && op.attempts > 0)) finish(op);
    };
    const limit = window.setTimeout(() => finish(null), waitMs);
    const unsubscribe = subscribeOffline(look);
    look();
  });
}

/** Sends one again as it is, at the person's request; `confirm`: they said an old one is still wanted. */
export async function retryOp(id: string): Promise<void> {
  const op = state.ops.find((item) => item.id === id);
  if (!op || !isUnsent(op)) return;
  await db.patchOps([{ id, patch: { state: "pending", attempts: 0, nextAttemptAt: 0, ...(op.error === "tooOld" ? { confirmed: true } : {}) } }]);
  await reload();
  void syncNow();
}

/** Removes one from the device for good, at the person's request, with what is meaningless without it. */
export async function discardOperation(id: string): Promise<void> {
  if (!owner) return;
  await db.discardOp(owner.userId, id);
  await reload();
  kick();
}

/** After signing in again. */
export function resumeOffline() {
  set({ pause: null });
  kick();
}

// ── Sending ─────────────────────────────────────────────────────────────────

let running = false;
let again = false;
let timer: number | undefined;
let small = false;
let requestFailures = 0;

/** Something may be ready to be sent. */
export function kick() {
  void run();
}

/** Now, whatever a retry was waiting for: the connection returned, or the person pressed the button. */
export async function syncNow(): Promise<void> {
  if (!owner) return;
  if (state.pause) set({ pause: null });
  const waiting = state.ops.filter((op) => (op.state === "pending" || op.state === "failed") && op.nextAttemptAt > 0);
  if (waiting.length > 0) {
    await db.patchOps(waiting.map((op) => ({ id: op.id, patch: { nextAttemptAt: 0 } })));
    await reload();
  }
  if (!isOnline() && !(await checkConnection())) return;
  requestFailures = 0;
  await run();
}

async function run(): Promise<void> {
  if (running) { again = true; return; }
  if (!owner || !isOnline() || state.pause) return;
  running = true;
  window.clearTimeout(timer);
  try {
    do {
      again = false;
      const mine = await alone(owner.userId, sendAll);
      // Another tab is sending: it is told, and looked after in case it closed at that moment.
      if (!mine) { channel?.postMessage({ type: "kick" }); break; }
    } while (again && owner && isOnline() && !state.pause);
  } finally {
    running = false;
    if (state.running) set({ running: false });
    plan();
  }
}

/** Runs `work` in one tab of the browser at a time; false: another one has it. */
async function alone(userId: string, work: () => Promise<void>): Promise<boolean> {
  if (!navigator.locks) { await work(); return true; }
  return navigator.locks.request(`suc-offline-sync:${userId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await work();
    return true;
  });
}

/** The next automatic attempt, only when something waits for one. */
function plan() {
  window.clearTimeout(timer);
  if (!owner || !isOnline() || state.pause) return;
  const due = nextDue(state.ops);
  if (due !== null) timer = window.setTimeout(kick, Math.max(due - Date.now(), requestFailures > 0 ? retryDelay(requestFailures) : 1_500));
}

async function sendAll(): Promise<void> {
  const current = owner;
  if (!current) return;
  // Only the tab that holds the lock sends: whatever is still "syncing" belongs to a request nobody waits for any more.
  const stuck = (await db.readOps(current.userId)).filter((op) => op.state === "syncing");
  if (stuck.length > 0) await db.patchOps(stuck.map((op) => ({ id: op.id, patch: { state: "pending" } })));
  await bringPoints(current);
  await reload();
  while (owner === current && isOnline() && !state.pause) {
    const batch = pickBatch(state.ops, Date.now(), small ? SMALL_BATCH : FULL_BATCH, jobs);
    if (batch.length === 0) return;
    if (!(await sendBatch(batch))) return;
  }
}

/** The route recorded without a connection, once its trip can be on the server. */
async function bringPoints(current: db.Owner) {
  for (const tripId of await db.tripsWithPoints(current.userId).catch(() => [])) await db.pointsToOps(current, tripId, TRACKING_CONFIG.maxPointsPerBatch);
}

/** Sends one request and stores its answers; false: stop for now. */
async function sendBatch(batch: readonly OfflineOp[]): Promise<boolean> {
  const form = new FormData();
  const lost: string[] = [];
  const sending: OfflineOp[] = [];
  let bytes = 0;
  for (const op of batch) {
    const blobs = await Promise.all(op.files.map((file) => db.readFile(op.id, file.id)));
    if (blobs.some((blob) => blob === null)) { lost.push(op.id); continue; }
    sending.push(op);
    op.files.forEach((file, index) => {
      form.append(fileField(op.id, file.field), blobs[index]!, file.name);
      bytes += file.size;
    });
  }
  // The device lost a file (its storage was cleared by hand): the person is told, it is not sent without it.
  if (lost.length > 0) await db.patchOps(lost.map((id) => ({ id, patch: { state: "attention", error: "fileLost" } })));
  if (sending.length === 0) { await reload(); return true; }
  const wire = sending.map((op): WireOp => ({
    id: op.id, userId: op.userId, branchId: op.branchId, role: op.role, kind: op.kind, entityId: op.entityId, payload: op.payload,
    needs: [...op.needs, ...op.after], capturedAt: op.capturedAt, confirmed: op.confirmed, fileCount: op.files.length,
  }));
  form.append("body", JSON.stringify({ sentAt: Date.now(), ops: wire }));
  await db.patchOps(sending.map((op) => ({ id: op.id, patch: { state: "syncing" } })));
  set({ running: true });
  await reload();

  const back = (patch: (op: OfflineOp) => Partial<OfflineOp>) => db.patchOps(sending.map((op) => ({ id: op.id, patch: { state: "pending" as const, ...patch(op) } })));
  let response: Response;
  let body: { answers?: OpAnswer[] } | null;
  // A network that is gone gives no answer: the operations wait again at once, instead of "sending" until the time is up.
  const cut = new AbortController();
  const stop = () => cut.abort();
  // 30 seconds, and time for the files on a connection of 15 KB a second.
  const timer = setTimeout(stop, 30_000 + bytes / 15);
  window.addEventListener("offline", stop);
  try {
    response = await fetch("/api/sync", { method: "POST", body: form, credentials: "same-origin", cache: "no-store", signal: cut.signal });
    body = await response.json().catch(() => null) as { answers?: OpAnswer[] } | null;
  } catch {
    // No answer. It may have arrived all the same; the server knows its id. Smaller requests get through more easily.
    requestFailures += 1;
    small = sending.length > 1 || small;
    await back(() => ({}));
    connectionFailed();
    await reload();
    return false;
  } finally {
    clearTimeout(timer);
    window.removeEventListener("offline", stop);
  }
  connectionWorks();

  if (response.status === 401 || response.status === 403 || response.status === 409) {
    // Everything stays on the device until the person can send again.
    await back(() => ({}));
    await reload();
    set({ pause: response.status === 401 ? "signIn" : response.status === 403 ? "noAccess" : "off" });
    return false;
  }
  if (response.status === 413 || response.status === 400) {
    if (sending.length > 1) { small = true; await back(() => ({})); } else await back(() => ({ state: "attention", error: response.status === 413 ? "tooLarge" : "invalid" }));
    await reload();
    return true;
  }
  if (!response.ok || !Array.isArray(body?.answers)) {
    requestFailures += 1;
    // Closed for maintenance is nobody's failure: everything waits on the device until the system opens.
    const closed = response.status === 503 && (body as { error?: string } | null)?.error === "maintenance";
    await back((op) => (closed ? {} : failedOnce(op, "failed")));
    await reload();
    return false;
  }

  requestFailures = 0;
  const now = Date.now();
  const answers = new Map(body.answers.map((answer) => [answer.id, answer]));
  let wrongAccount = false;
  const patches = sending.map((op): { id: string; patch: Partial<OfflineOp> } => {
    const answer = answers.get(op.id);
    if (answer?.error === "wrongAccount") wrongAccount = true;
    return { id: op.id, patch: afterAnswer(op, answer, now) };
  });
  await db.patchOps(patches);
  // Large requests again after a small one worked.
  small = false;
  await reload();
  set({ lastSyncAt: now, ...(wrongAccount ? { pause: "signIn" as const } : {}) });
  const applied = state.ops.filter((op) => answers.get(op.id)?.status === "applied");
  if (applied.length > 0) appliedListeners.forEach((listener) => listener(applied));
  return !wrongAccount;
}

function failedOnce(op: OfflineOp, error: string): Partial<OfflineOp> {
  const attempts = op.attempts + 1;
  return { attempts, error, nextAttemptAt: Date.now() + retryDelay(attempts), state: attempts >= FAILED_AFTER ? "failed" : "pending" };
}

function afterAnswer(op: OfflineOp, answer: OpAnswer | undefined, now: number): Partial<OfflineOp> {
  switch (answer?.status) {
    case "applied": return { state: "synced", error: null, result: answer.result ?? {}, appliedAt: answer.at ?? now, syncedAt: now };
    case "conflict": return { state: "conflict", error: answer.error ?? null, result: answer.result ?? null };
    case "rejected": return answer.error === "wrongAccount" ? { state: "pending" } : { state: "attention", error: answer.error ?? null, result: answer.result ?? null };
    // Not a failure: a task is active, or another request has it. Asked again, without counting.
    case "wait": return { state: "pending", error: answer.error ?? null, nextAttemptAt: now + 60_000 };
    case "skipped": return { state: "pending" };
    case "retry": return answer.error === "busy" ? { state: "pending", nextAttemptAt: now + 5_000 } : failedOnce(op, answer.error ?? "failed");
    default: return failedOnce(op, "failed");
  }
}

// ── The route of a trip ─────────────────────────────────────────────────────

let activeTrip: string | null = null;
const activeTripKey = (userId: string) => `activeTrip:${userId}`;
/** The trip the pages show as open, so that its route can be kept without a connection. */
export function noteActiveTrip(tripId: string | null) {
  if (activeTrip === tripId || !owner) return;
  activeTrip = tripId;
  void db.writeMeta(activeTripKey(owner.userId), tripId).catch(() => {});
}
/**
 * Whether a trip is under way as far as this device knows, for a page that shows no trip (opened again without a
 * connection, say). `serverSays`: the server answered that none is, so only one it has not received counts.
 */
export async function activeTripHere(userId: string, serverSays: boolean): Promise<boolean> {
  try {
    const [noted, ops] = await Promise.all([db.readMeta<string | null>(activeTripKey(userId)), db.readOps(userId)]);
    if (!noted || ops.some((op) => op.kind === "trip.end" && op.entityId === noted)) return false;
    if (serverSays && !ops.some((op) => op.kind === "trip.start" && op.entityId === noted && isUnsent(op))) return false;
    activeTrip ??= noted;
    return true;
  } catch {
    return false;
  }
}

/** Route points stay on the device while there is no connection, or while the trip itself is not on the server yet. */
const staysHere = (tripId: string) => !isOnline() || state.ops.some((op) => op.kind === "trip.start" && op.entityId === tripId && isUnsent(op));

/** Keeps route points when they cannot go straight to the server. False: the tracker sends them as always. */
export async function keepPoints(points: readonly db.GpsPoint[]): Promise<boolean> {
  if (!owner || !activeTrip || points.length === 0 || !staysHere(activeTrip)) return false;
  return db.addPoints(owner.userId, activeTrip, points).then(() => true, () => false);
}
/** Before a trip is ended: its route goes first. `points`: those the tracker still holds; true: they are kept here. */
export async function storeRoute(tripId: string, points: readonly db.GpsPoint[]): Promise<boolean> {
  if (!owner) return false;
  const keep = points.length > 0 && staysHere(tripId) && await db.addPoints(owner.userId, tripId, points).then(() => true, () => false);
  await db.pointsToOps(owner, tripId, TRACKING_CONFIG.maxPointsPerBatch).catch(() => []);
  return keep;
}
