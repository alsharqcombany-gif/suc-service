import { isLaterAction, isRepeatable } from "./later";
import assert from "node:assert/strict";
import { test } from "node:test";
import { answerFor, blockedBy, countOps, eventTimeOf, KEEP_OPS_MS, LIVE_WITHIN_MS, nextDue, opStatus, orderOf, pickBatch, retryDelay, storageLevel, uploadJobs, waitingJobs, withDependents, type OfflineOp, type OpFile } from "./model";
import { offlineRoles, isDraining, mayKeepPage } from "./switch";

let seq = 0;
function op(patch: Partial<OfflineOp> & Pick<OfflineOp, "kind">): OfflineOp {
  seq += 1;
  return {
    id: `op${seq}`, seq, userId: "u1", role: "worker", branchId: "b1", entityId: null, payload: {}, files: [], needs: [], after: [], label: null,
    capturedAt: seq * 1_000, state: "pending", attempts: 0, nextAttemptAt: 0, error: null, result: null, appliedAt: null, syncedAt: null, ...patch,
  };
}
const photo = (size = 300_000): OpFile => ({ id: `f${seq}`, field: "photo", name: "photo.jpg", type: "image/jpeg", size });
/** Adds one in the order a device would. */
function add(list: OfflineOp[], patch: Partial<OfflineOp> & Pick<OfflineOp, "kind">): OfflineOp {
  const next = op(patch);
  const order = orderOf(next, list);
  const full = { ...next, needs: order.needs, after: order.after };
  list.push(full);
  return full;
}

test("a whole shift offline goes to the server in the order it was done", () => {
  const list: OfflineOp[] = [];
  const start = add(list, { kind: "work.start", entityId: "t1" });
  const before = add(list, { kind: "work.photo", entityId: "t1", files: [photo()] });
  const after = add(list, { kind: "work.photo", entityId: "t1", files: [photo()] });
  const finish = add(list, { kind: "work.finish", entityId: "t1" });
  const trip = add(list, { kind: "trip.start", entityId: "r1" });
  const end = add(list, { kind: "trip.end", entityId: "r1" });
  const second = add(list, { kind: "work.start", entityId: "t2" });
  assert.deepEqual(before.needs, [start.id]);
  assert.deepEqual([...finish.after].sort(), [before.id, after.id].sort());
  assert.deepEqual(trip.after, [finish.id]);
  assert.deepEqual(second.after, [finish.id, end.id]);
  const sent: string[] = [];
  let left = list;
  for (let round = 0; round < 10 && left.length > 0; round += 1) {
    const batch = pickBatch(left, 1e12, { ops: 2, bytes: 1e9 });
    sent.push(...batch.map((item) => item.id));
    left = left.filter((item) => !batch.includes(item));
  }
  assert.deepEqual(sent, [start.id, before.id, after.id, finish.id, trip.id, end.id, second.id]);
});

test("photos wait behind small operations, and one too large goes alone", () => {
  const list: OfflineOp[] = [];
  const big = add(list, { kind: "card.photo", payload: { cardId: "c1" }, files: [photo(5_000_000)] });
  const note = add(list, { kind: "note.save" });
  assert.deepEqual(pickBatch(list, 1).map((item) => item.id), [note.id]);
  assert.deepEqual(pickBatch([big], 1).map((item) => item.id), [big.id]);
});

test("nothing that waits for a person or for later is sent", () => {
  const list = [op({ kind: "note.save", state: "conflict" }), op({ kind: "note.save", state: "attention" }), op({ kind: "note.save", state: "synced" }), op({ kind: "note.save", state: "failed", nextAttemptAt: 50 })];
  assert.equal(pickBatch(list, 49).length, 0);
  assert.equal(pickBatch(list, 50).length, 1);
  assert.equal(nextDue(list), 50);
});

test("an operation whose start was refused is held, shown and discarded with it", () => {
  const list: OfflineOp[] = [];
  const start = add(list, { kind: "work.start", entityId: "t1" });
  const shot = add(list, { kind: "work.photo", entityId: "t1", files: [photo()] });
  const other = add(list, { kind: "note.save" });
  const refused = list.map((item) => (item.id === start.id ? { ...item, state: "conflict" as const } : item));
  assert.deepEqual(pickBatch(refused, 1).map((item) => item.id), [other.id]);
  assert.deepEqual(blockedBy(refused, shot).map((item) => item.id), [start.id]);
  assert.deepEqual(withDependents(refused, start.id).map((item) => item.id), [start.id, shot.id]);
  assert.deepEqual(countOps(refused), { waiting: 3, files: 1, syncing: 0, synced: 0, failed: 0, person: 1 });
});

test("edits of one card keep their order, its photos do not wait for them", () => {
  const list: OfflineOp[] = [];
  const create = add(list, { kind: "card.create" });
  const shot = add(list, { kind: "card.photo", payload: { cardOp: create.id }, files: [photo()] });
  const stage = add(list, { kind: "card.stage", payload: { cardOp: create.id } });
  const edit = add(list, { kind: "card.update", payload: { cardOp: create.id } });
  assert.deepEqual([shot.needs, shot.after], [[create.id], []]);
  assert.deepEqual(edit.after, [stage.id]);
});

test("a saved operation is never called sent", () => {
  assert.equal(opStatus(op({ kind: "note.save" }), false), "saved");
  assert.equal(opStatus(op({ kind: "note.save" }), true), "pending");
  assert.equal(opStatus(op({ kind: "work.photo", state: "syncing", files: [photo()] }), true), "uploading");
  assert.equal(opStatus(op({ kind: "note.save", state: "synced" }), false), "synced");
});

test("the wait before trying again doubles up to five minutes", () => {
  assert.deepEqual([1, 2, 3, 20].map((attempts) => retryDelay(attempts, 0.5)), [5_000, 10_000, 20_000, 300_000]);
  assert.ok(retryDelay(1, 0) >= 3_750 && retryDelay(1, 1) <= 6_250);
});

test("the server's own words decide between trying again, a conflict and a refusal", () => {
  assert.equal(answerFor("failed"), "retry");
  assert.equal(answerFor("activeTask"), "wait");
  assert.equal(answerFor("stale"), "conflict");
  assert.equal(answerFor("branchChanged"), "conflict");
  assert.equal(answerFor("forbidden"), "rejected");
});

test("the time of an operation survives a wrong device clock, and is never in the future", () => {
  const now = 1_000_000_000;
  const wrong = now + 5 * 60 * 60_000;
  assert.deepEqual(eventTimeOf(wrong - 3_600_000, wrong, now), { at: now - 3_600_000, late: true });
  assert.deepEqual(eventTimeOf(wrong - LIVE_WITHIN_MS + 1, wrong, now), { at: now, late: false });
  assert.deepEqual(eventTimeOf(wrong + 9_000_000, wrong, now), { at: now, late: false });
});

test("room on the device", () => {
  assert.equal(storageLevel(undefined, undefined), "ok");
  assert.equal(storageLevel(10, 1e9), "ok");
  assert.equal(storageLevel(985e6, 1e9), "low");
  assert.equal(storageLevel(996e6, 1e9), "full");
  assert.ok(KEEP_OPS_MS > 0);
});

test("the switch: off unless it is understood, by role, and draining", () => {
  assert.equal(offlineRoles(undefined)("worker"), false);
  assert.equal(offlineRoles("yes")("worker"), false);
  assert.equal(offlineRoles("on")("driver"), true);
  assert.equal(offlineRoles("on")(null), false);
  assert.equal(offlineRoles("worker, driver")("supervisor"), false);
  assert.equal(offlineRoles("worker, driver")("driver"), true);
  assert.equal(offlineRoles("drain")("worker"), false);
  assert.equal(isDraining(" Drain "), true);
});

test("pages with secrets are never kept on the device", () => {
  for (const path of ["/admin/accounts", "/vault", "/view/123", "/admin/settings", "/login"]) assert.equal(mayKeepPage(path), false, path);
  for (const path of ["/", "/work", "/trips", "/maintenance-cards/1"]) assert.equal(mayKeepPage(path), true, path);
});

test("changes of a page wait in order for one record, and one refused does not hold back another's", () => {
  const save = (id: string, entityId: string, state: OfflineOp["state"] = "pending") => ({ id, seq: 1, kind: "page.save", entityId, payload: { action: "workshops.rate", args: [] }, state } as unknown as OfflineOp);
  const waiting = [save("a", "shop-1"), save("b", "shop-2", "conflict")];
  assert.deepEqual(orderOf(save("c", "shop-1"), waiting), { needs: [], after: ["a"] });
  assert.deepEqual(orderOf(save("d", "shop-3"), waiting), { needs: [], after: [] });
});

test("only a change that may be made twice is kept when its answer was lost", () => {
  assert.equal(isRepeatable("saved.toggle"), true);
  for (const action of ["tasks.assign", "tasks.assignDriver", "workshops.save", "cards.requestUpdate"] as const) assert.equal(isRepeatable(action), false);
  assert.equal(isLaterAction("accounts.suspend"), false);
});

test("work done offline goes one task at a time, each whole before the next (user request 2026-12-31)", () => {
  const list: OfflineOp[] = [];
  const work = (id: string) => {
    add(list, { kind: "card.create", id, label: id });
    for (let i = 0; i < 3; i += 1) add(list, { kind: "card.photo", payload: { cardOp: id }, files: [photo()] });
  };
  work("c1");
  work("c2");
  const message = add(list, { kind: "chat.send", payload: { contactId: "p1" } });
  const jobs = waitingJobs(list);
  assert.deepEqual(jobs, ["card:c1", "card:c2"]);
  let left: readonly OfflineOp[] = list;
  const sent: string[][] = [];
  for (let round = 0; round < 10; round += 1) {
    const batch = pickBatch(left, 1e12, undefined, jobs);
    if (batch.length === 0) break;
    sent.push(batch.map((item) => (item.kind === "card.create" ? item.id : String(item.payload.cardOp ?? item.kind))));
    left = left.map((item) => (batch.includes(item) ? { ...item, state: "synced" as const } : item));
  }
  assert.deepEqual(sent, [["c1", "chat.send"], ["c1", "c1", "c1"], ["c2"], ["c2", "c2", "c2"]]);
  assert.equal(message.state, "pending");
  // One that the server cannot take now does not hold up the next.
  const later = list.map((item) => (item.id === "c1" ? { ...item, nextAttemptAt: 2e12 } : item));
  assert.ok(pickBatch(later, 1e12, undefined, jobs).some((item) => item.id === "c2"));
  // Done with a connection: whether a card may be opened is known at once, before the photos of the one before it.
  const online = list.map((item) => (item.id === "c1" ? { ...item, state: "synced" as const } : item));
  assert.ok(pickBatch(online, 1e12).some((item) => item.id === "c2"));
});

test("each uploaded task has its number, its name and its photos", () => {
  const list: OfflineOp[] = [];
  add(list, { kind: "work.start", entityId: "t1", label: "Wash · 5455", state: "synced" });
  add(list, { kind: "work.photo", entityId: "t1", files: [photo()], state: "synced" });
  add(list, { kind: "work.finish", entityId: "t1", label: "5455" });
  add(list, { kind: "work.start", entityId: "t2", label: "Wash · 2151" });
  add(list, { kind: "work.photo", entityId: "t2", files: [photo()] });
  // The road of a trip still under way is not worth a message.
  add(list, { kind: "trip.points", entityId: "r1" });
  const jobs = waitingJobs(list);
  assert.deepEqual(jobs, ["task:t1", "task:t2"]);
  const [first, second] = uploadJobs(list, jobs);
  assert.deepEqual([first.number, first.total, first.label, first.photosSent, first.photos, first.state], [1, 2, "Wash · 5455", 1, 1, "waiting"]);
  assert.deepEqual([second.number, second.state, second.photosSent], [2, "waiting", 0]);
  assert.equal(uploadJobs(list.map((item) => (item.entityId === "t1" ? { ...item, state: "synced" as const } : item)), jobs)[0].state, "done");
  assert.equal(uploadJobs(list.map((item) => (item.kind === "work.finish" ? { ...item, state: "conflict" as const } : item)), jobs)[0].state, "stopped");
});
