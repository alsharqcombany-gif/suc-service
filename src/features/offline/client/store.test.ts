import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addOps, addPoints, discardOp, dropDraft, freeSpace, listDrafts, patchOps, pointsToOps, readDraft, readFile, readOps, saveDraft, tidyUp } from "./db";
import { KEEP_FILES_MS, KEEP_OPS_MS } from "../model";

const me = { userId: "u1", role: "worker", branchId: "b1" };
const picture = (bytes: number) => new Blob([new Uint8Array(bytes).fill(7)], { type: "image/jpeg" });

test("operations and their files are stored together, and only for their owner", async () => {
  const [start, photo] = await addOps(me, [
    { id: "a1", kind: "work.start", entityId: "t1", payload: { taskType: "wash" } },
    { id: "a2", kind: "work.photo", entityId: "t1", payload: { phase: "before" }, files: [{ field: "photo", blob: picture(1_000), name: "p.jpg" }] },
  ]);
  assert.deepEqual(photo.needs, [start.id]);
  assert.ok(photo.seq > start.seq);
  assert.equal((await readFile(photo.id, photo.files[0].id))?.size, 1_000);
  assert.equal((await readOps("u1")).length, 2);
  assert.equal((await readOps("u2")).length, 0);
});

test("a failed write leaves nothing behind", async () => {
  await assert.rejects(addOps(me, [{ id: "b1", kind: "note.save" }, { id: "b1", kind: "note.save" }]));
  assert.equal((await readOps("u1")).some((op) => op.id === "b1"), false);
});

test("only the latest unsent notes of a task are kept", async () => {
  await addOps(me, [{ id: "n1", kind: "work.notes", entityId: "t1", payload: { notes: "one" } }]);
  await addOps(me, [{ id: "n2", kind: "work.notes", entityId: "t1", payload: { notes: "two" } }]);
  const notes = (await readOps("u1")).filter((op) => op.kind === "work.notes");
  assert.deepEqual(notes.map((op) => op.id), ["n2"]);
});

test("cleaning never touches what was not sent, however old", async () => {
  const now = Date.now();
  await addOps(me, [{ id: "old", kind: "card.photo", capturedAt: 1, files: [{ field: "photo", blob: picture(10) }] }, { id: "sent", kind: "card.photo", files: [{ field: "photo", blob: picture(10) }] }]);
  await patchOps([{ id: "sent", patch: { state: "synced", syncedAt: now, appliedAt: now } }]);
  await tidyUp("u1", now + KEEP_FILES_MS + 1_000);
  const byId = async (id: string) => (await readOps("u1")).find((op) => op.id === id);
  const sent = await byId("sent");
  assert.equal(sent?.filesDropped, true);
  assert.equal(await readFile("sent", sent!.files[0].id), null);
  await tidyUp("u1", now + KEEP_OPS_MS + 1_000);
  assert.equal(await byId("sent"), undefined);
  const old = await byId("old");
  assert.equal((await readFile("old", old!.files[0].id))?.size, 10);
  assert.equal(await freeSpace("u1"), 0);
});

test("discarding a start takes its photos with it", async () => {
  await discardOp("u1", "a1");
  const left = (await readOps("u1")).map((op) => op.id);
  assert.equal(left.includes("a1") || left.includes("a2") || left.includes("n2"), false);
  assert.ok(left.includes("old"));
});

test("a draft keeps its photos while only the text changes, and goes when the form is sent", async () => {
  await saveDraft("u1", "work.start", { fields: { title: ["a"] } }, { photos: [picture(20)] });
  await saveDraft("u1", "work.start", { fields: { title: ["ab"] } });
  const draft = await readDraft<{ fields: { title: string[] } }>("u1", "work.start");
  assert.deepEqual(draft?.value.fields.title, ["ab"]);
  assert.equal((draft?.files.photos as Blob[])[0].size, 20);
  assert.equal(await readDraft("u2", "work.start"), null);
  assert.deepEqual((await listDrafts("u1")).map((item) => item.key), ["work.start"]);
  await addOps(me, [{ kind: "note.save" }], "work.start");
  assert.equal(await readDraft("u1", "work.start"), null);
  assert.equal((await listDrafts("u1")).length, 0);
  await dropDraft("u1", "work.start");
});

test("the route of a trip becomes operations of a limited size, in order, once", async () => {
  await addOps(me, [{ id: "trip", kind: "trip.start", entityId: "r1" }]);
  const point = (recordedAt: number) => ({ lat: 24, lng: 46, accuracyM: 5, speedMps: null, headingDeg: null, recordedAt });
  await addPoints("u1", "r1", [1, 2, 3, 4, 5].map(point));
  const ops = await pointsToOps(me, "r1", 2);
  assert.deepEqual(ops.map((op) => (op.payload.points as unknown[]).length), [2, 2, 1]);
  assert.ok(ops.every((op) => op.needs.includes("trip")));
  assert.equal((await pointsToOps(me, "r1", 2)).length, 0);
});
