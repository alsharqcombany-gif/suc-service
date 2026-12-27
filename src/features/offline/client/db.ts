import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { KEEP_FILES_MS, KEEP_OPS_MS, REPLACES, orderOf, storageLevel, withDependents, type OfflineOp, type OpFile, type OpKind, type StorageLevel } from "../model";

/**
 * The device's own store: operations, their files, unfinished forms and the route of a trip. IndexedDB, so it
 * survives a closed browser and a restarted device, and files stay on disk until one is sent or shown.
 *
 * No password, session or key is ever written here: who may send is decided by the session cookie, on the server.
 */

type Draft = { id: string; userId: string; key: string; at: number; value: unknown };
export type GpsPoint = Readonly<{ lat: number; lng: number; accuracyM: number | null; speedMps: number | null; headingDeg: number | null; recordedAt: number }>;
type StoredPoint = { userId: string; tripId: string; point: GpsPoint };

interface Schema extends DBSchema {
  ops: { key: string; value: OfflineOp; indexes: { user: string } };
  files: { key: string; value: { id: string; opId: string; blob: Blob }; indexes: { op: string } };
  drafts: { key: string; value: Draft; indexes: { user: string } };
  points: { key: number; value: StoredPoint; indexes: { trip: [string, string] } };
  meta: { key: string; value: unknown };
}

const NAME = "suc-offline";
let opening: Promise<IDBPDatabase<Schema>> | null = null;

function database(): Promise<IDBPDatabase<Schema>> {
  opening ??= openDB<Schema>(NAME, 1, {
    upgrade(db) {
      db.createObjectStore("ops", { keyPath: "id" }).createIndex("user", "userId");
      db.createObjectStore("files", { keyPath: "id" }).createIndex("op", "opId");
      db.createObjectStore("drafts", { keyPath: "id" }).createIndex("user", "userId");
      db.createObjectStore("points", { autoIncrement: true }).createIndex("trip", ["userId", "tripId"]);
      db.createObjectStore("meta");
    },
    // Another tab runs a newer version of the app: let it upgrade, and open again when needed.
    blocking(_current, _blocked, event) { (event.target as IDBDatabase | null)?.close(); opening = null; },
    terminated() { opening = null; },
  }).catch((error: unknown) => { opening = null; throw error; });
  return opening;
}

/** The device has no room for what the person saved. Nothing was stored, and nothing else was removed. */
export class StorageFullError extends Error {
  constructor() { super("storage full"); this.name = "StorageFullError"; }
}
const isFull = (error: unknown) => (error as { name?: string } | null)?.name === "QuotaExceededError";
async function orFull<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw isFull(error) ? new StorageFullError() : error;
  }
}

/** The bytes themselves: a photo picked from the gallery is otherwise a pointer to a file that may be gone later. */
const detached = async (blob: Blob) => new Blob([await blob.arrayBuffer()], { type: blob.type });
const fileId = (opId: string, id: string) => `${opId}/${id}`;

export type NewOp = Readonly<{
  id?: string;
  kind: OpKind;
  entityId?: string | null;
  payload?: Record<string, unknown>;
  files?: readonly Readonly<{ field: string; blob: Blob; name?: string }>[];
  label?: string | null;
  view?: Record<string, unknown>;
  needs?: readonly string[];
  capturedAt?: number;
}>;
export type Owner = Readonly<{ userId: string; role: string | null; branchId: string | null }>;

/** Stores operations with their files, all or none, and only answers when they are on the disk. `draft`: the form they came from, no longer unfinished. */
export async function addOps(owner: Owner, items: readonly NewOp[], draft?: DraftKey): Promise<OfflineOp[]> {
  const prepared = await Promise.all(items.map(async (item) => ({
    item,
    files: await Promise.all((item.files ?? []).map(async (file): Promise<{ meta: OpFile; blob: Blob }> => {
      const blob = await detached(file.blob);
      return { blob, meta: { id: crypto.randomUUID(), field: file.field, name: file.name ?? "file", type: blob.type, size: blob.size } };
    })),
  })));
  return orFull(async () => {
    const db = await database();
    const tx = db.transaction(["ops", "files", "meta", "drafts"], "readwrite", { durability: "strict" });
    try {
      const ops = tx.objectStore("ops");
      const mine = await ops.index("user").getAll(owner.userId);
      let seq = Number(await tx.objectStore("meta").get("seq") ?? 0);
      const added: OfflineOp[] = [];
      for (const { item, files } of prepared) {
        const entityId = item.entityId ?? null;
        const payload = item.payload ?? {};
        for (const old of mine.filter((op) => REPLACES.includes(item.kind) && op.kind === item.kind && op.entityId === entityId && (op.state === "pending" || op.state === "failed"))) {
          await ops.delete(old.id);
          mine.splice(mine.indexOf(old), 1);
        }
        const order = orderOf({ kind: item.kind, entityId, payload }, mine);
        const op: OfflineOp = {
          id: item.id ?? crypto.randomUUID(), seq: ++seq, userId: owner.userId, role: owner.role, branchId: owner.branchId,
          kind: item.kind, entityId, payload, files: files.map((file) => file.meta),
          needs: [...new Set([...order.needs, ...(item.needs ?? [])])], after: order.after,
          label: item.label ?? null, ...(item.view ? { view: item.view } : {}),
          capturedAt: item.capturedAt ?? Date.now(), state: "pending", attempts: 0, nextAttemptAt: 0, error: null, result: null, appliedAt: null, syncedAt: null,
        };
        await ops.add(op);
        for (const file of files) await tx.objectStore("files").add({ id: fileId(op.id, file.meta.id), opId: op.id, blob: file.blob });
        mine.push(op);
        added.push(op);
      }
      if (draft) for (const id of [draftId(owner.userId, draft), draftId(owner.userId, draft) + FILES]) await tx.objectStore("drafts").delete(id);
      await tx.objectStore("meta").put(seq, "seq");
      await tx.done;
      return added;
    } catch (error) {
      try { tx.abort(); } catch { /* already ended */ }
      await tx.done.catch(() => {});
      throw error;
    }
  });
}

export async function readOps(userId: string): Promise<OfflineOp[]> {
  return (await (await database()).getAllFromIndex("ops", "user", userId)).sort((a, b) => a.seq - b.seq);
}

/** Changes stored operations; one removed meanwhile (by the person, in another tab) stays removed. */
export async function patchOps(changes: readonly Readonly<{ id: string; patch: Partial<OfflineOp> }>[]): Promise<void> {
  const tx = (await database()).transaction("ops", "readwrite");
  await Promise.all(changes.map(async ({ id, patch }) => {
    const op = await tx.store.get(id);
    if (op) await tx.store.put({ ...op, ...patch });
  }));
  await tx.done;
}

export async function readFile(opId: string, id: string): Promise<Blob | null> {
  return (await (await database()).get("files", fileId(opId, id)))?.blob ?? null;
}

async function removeOps(ids: readonly string[]): Promise<void> {
  const tx = (await database()).transaction(["ops", "files"], "readwrite");
  for (const id of ids) {
    await tx.objectStore("ops").delete(id);
    for (const key of await tx.objectStore("files").index("op").getAllKeys(id)) await tx.objectStore("files").delete(key);
  }
  await tx.done;
}

/** At the person's own request only: the operation, and what is meaningless without it. */
export async function discardOp(userId: string, id: string): Promise<void> {
  await removeOps(withDependents(await readOps(userId), id).map((op) => op.id));
}

/** Clears copies of what is safely on the server. Whatever was not sent stays, however old. */
export async function tidyUp(userId: string, now = Date.now()): Promise<void> {
  const sent = (await readOps(userId)).filter((op) => op.state === "synced" && op.syncedAt !== null);
  await removeOps(sent.filter((op) => now - op.syncedAt! > KEEP_OPS_MS).map((op) => op.id));
  const old = sent.filter((op) => now - op.syncedAt! <= KEEP_OPS_MS && now - op.syncedAt! > KEEP_FILES_MS && op.files.length > 0 && !op.filesDropped);
  if (old.length > 0) await dropFiles(old);
}

/** Room is needed: the copies of photos that are on the server already go at once. */
export async function freeSpace(userId: string): Promise<number> {
  const sent = (await readOps(userId)).filter((op) => op.state === "synced" && op.files.length > 0 && !op.filesDropped);
  await dropFiles(sent);
  return sent.length;
}

async function dropFiles(ops: readonly OfflineOp[]): Promise<void> {
  const tx = (await database()).transaction(["ops", "files"], "readwrite");
  for (const op of ops) {
    for (const key of await tx.objectStore("files").index("op").getAllKeys(op.id)) await tx.objectStore("files").delete(key);
    await tx.objectStore("ops").put({ ...op, filesDropped: true });
  }
  await tx.done;
}

// ── Unfinished forms ────────────────────────────────────────────────────────

/** The operation a form will make, and the record it is about. */
export type DraftKey = OpKind | `${OpKind}:${string}`;
/** Files are a record of their own: typing a letter does not write every photo again. */
const FILES = "#files";
const draftId = (userId: string, key: string) => `${userId}:${key}`;

async function detachedAll(value: unknown): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map(detachedAll));
  if (value instanceof File) return new File([await value.arrayBuffer()], value.name, { type: value.type });
  return value instanceof Blob ? detached(value) : value;
}

/** `files`: only when they changed. */
export async function saveDraft(userId: string, key: DraftKey, value: unknown, files?: Readonly<Record<string, unknown>>): Promise<void> {
  const kept = files && Object.fromEntries(await Promise.all(Object.entries(files).map(async ([name, file]) => [name, await detachedAll(file)] as const)));
  await orFull(async () => {
    const tx = (await database()).transaction("drafts", "readwrite");
    const at = Date.now();
    await tx.store.put({ id: draftId(userId, key), userId, key, at, value });
    if (kept) await tx.store.put({ id: draftId(userId, key) + FILES, userId, key: key + FILES, at, value: kept });
    await tx.done;
  });
}
export async function readDraft<T>(userId: string, key: DraftKey): Promise<{ at: number; value: T; files: Readonly<Record<string, unknown>> } | null> {
  const db = await database();
  const draft = await db.get("drafts", draftId(userId, key));
  if (!draft) return null;
  const files = await db.get("drafts", draftId(userId, key) + FILES);
  return { at: draft.at, value: draft.value as T, files: (files?.value ?? {}) as Readonly<Record<string, unknown>> };
}
export async function dropDraft(userId: string, key: DraftKey): Promise<void> {
  const tx = (await database()).transaction("drafts", "readwrite");
  await tx.store.delete(draftId(userId, key));
  await tx.store.delete(draftId(userId, key) + FILES);
  await tx.done;
}
export async function listDrafts(userId: string): Promise<{ key: DraftKey; at: number }[]> {
  const mine = await (await database()).getAllFromIndex("drafts", "user", userId);
  return mine.filter((draft) => !draft.key.endsWith(FILES)).map(({ key, at }) => ({ key: key as DraftKey, at })).sort((a, b) => b.at - a.at);
}

// ── The route of a trip ─────────────────────────────────────────────────────

export async function addPoints(userId: string, tripId: string, points: readonly GpsPoint[]): Promise<void> {
  const tx = (await database()).transaction("points", "readwrite");
  await Promise.all(points.map((point) => tx.store.add({ userId, tripId, point })));
  await tx.done;
}
export async function tripsWithPoints(userId: string): Promise<string[]> {
  const db = await database();
  const trips = new Set<string>();
  for (let cursor = await db.transaction("points").store.index("trip").openKeyCursor(IDBKeyRange.bound([userId, ""], [userId, "\uffff"]), "nextunique"); cursor; cursor = await cursor.continue()) trips.add(cursor.key[1]);
  return [...trips];
}
/** Turns the stored points of a trip into operations of at most `size` points; both happen or neither does. */
export async function pointsToOps(owner: Owner, tripId: string, size: number): Promise<OfflineOp[]> {
  const db = await database();
  const range = IDBKeyRange.only([owner.userId, tripId]);
  const added: OfflineOp[] = [];
  for (;;) {
    const keys = await db.getAllKeysFromIndex("points", "trip", range, size);
    if (keys.length === 0) return added;
    const points = (await Promise.all(keys.map((key) => db.get("points", key)))).flatMap((row) => row ? [row.point] : []).sort((a, b) => a.recordedAt - b.recordedAt);
    const lastAt = points[points.length - 1].recordedAt;
    added.push(...await addOps(owner, [{ kind: "trip.points", entityId: tripId, payload: { points, lastAt }, capturedAt: Math.min(lastAt, Date.now()) }]));
    // Stopped between the two: the same points go twice, and the server keeps one per person and time.
    const tx = db.transaction("points", "readwrite");
    await Promise.all(keys.map((key) => tx.store.delete(key)));
    await tx.done;
  }
}

// ── Small notes of the engine itself ────────────────────────────────────────

export const readMeta = async <T>(key: string): Promise<T | undefined> => (await (await database()).get("meta", key)) as T | undefined;
export const writeMeta = async (key: string, value: unknown): Promise<void> => { await (await database()).put("meta", value, key); };

/** How much room is left, asked of the browser. */
export async function storageState(): Promise<{ level: StorageLevel; usage?: number; quota?: number }> {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return { level: storageLevel(usage, quota), usage, quota };
  } catch {
    return { level: "ok" };
  }
}

/** Asks the browser not to clear the store when the device runs low. */
export async function keepStorage(): Promise<boolean> {
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}
