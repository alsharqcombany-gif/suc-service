import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardSummary } from "../maintenance/model";
import type { InventoryItem } from "../inventory/model";
import type { MyTrip } from "../trips/model";
import type { WorkReport } from "../work/model";
import type { OfflineOp } from "./model";
import { overlayReports, overlayTaken, overlayTrips, shownOps } from "./overlay";
import { cardBase, newCards, overlayCardSummary } from "./overlay-cards";
import { overlayItems } from "./overlay-stock";

let seq = 0;
function op(patch: Partial<OfflineOp> & Pick<OfflineOp, "kind">): OfflineOp {
  seq += 1;
  return {
    id: `op${seq}`, seq, userId: "u1", role: "worker", branchId: "b1", entityId: null, payload: {}, files: [], needs: [], after: [], label: null,
    capturedAt: Date.UTC(2026, 11, 27, 8, seq), state: "pending", attempts: 0, nextAttemptAt: 0, error: null, result: null, appliedAt: null, syncedAt: null, ...patch,
  };
}
const urls = (opId: string) => `blob:${opId}`;
const noTrips = { page: { items: [] as MyTrip[], hasMore: false, cursor: null }, open: [] as MyTrip[], ended: 0, activeTripId: null };

test("a task done offline is on the page: started, photographed, finished, and marked as on the device", () => {
  const start = op({ kind: "work.start", entityId: "t1", payload: { taskType: "wash", title: "غسيل" }, view: { vehicle: "ABC 1234", minPhotos: { before: 1, after: 0 } } });
  const shot = op({ kind: "work.photo", entityId: "t1", payload: { phase: "before" }, files: [{ id: "f", field: "photo", name: "p", type: "image/jpeg", size: 1 }] });
  const finish = op({ kind: "work.finish", entityId: "t1", payload: { notes: " تم " } });
  const [report] = overlayReports([], [start, shot, finish], urls);
  assert.equal(report.id, "t1");
  assert.equal(report.status, "pending");
  assert.equal(report.notes, "تم");
  assert.equal(report.beforePhotoUrls.length, 1);
  assert.ok(report.beforePhotoUrls[0].includes(shot.id));
  assert.equal(report.durationMinutes, 2);
  assert.equal(report.onDevice, true);
});

test("notes recorded in the finish form take the place of the written ones, and a deleted recording is gone", () => {
  const start = op({ kind: "work.start", entityId: "t1", payload: { taskType: "wash" } });
  const notes = op({ kind: "work.notes", entityId: "t1", payload: { notes: "old" } });
  const recorded = op({ kind: "work.finish", entityId: "t1", payload: { notes: "" }, files: [{ id: "v", field: "voice", name: "voice", type: "audio/webm", size: 1 }] });
  const [spoken] = overlayReports([], [start, notes, recorded], () => "blob:x");
  assert.equal(spoken.status, "pending");
  assert.equal(spoken.notes, null);
  assert.ok(spoken.notesVoiceUrl?.includes(recorded.id));

  const server = { ...overlayReports([], [start], urls)[0], notesVoiceUrl: "https://x/voice.webm" } as WorkReport;
  const written = op({ kind: "work.finish", entityId: "t1", payload: { notes: "new", removeVoice: true } });
  const [typed] = overlayReports([server], [written], urls);
  assert.equal(typed.notesVoiceUrl, null);
  assert.equal(typed.notes, "new");
  const kept = op({ kind: "work.finish", entityId: "t1", payload: { notes: "" } });
  assert.equal(overlayReports([server], [kept], urls)[0].notesVoiceUrl, "https://x/voice.webm");
});

test("a photo the server's page already has is not shown twice", () => {
  const shot = op({ kind: "work.photo", entityId: "t1", payload: { phase: "after" }, files: [{ id: "f", field: "photo", name: "p", type: "image/jpeg", size: 1 }], state: "synced", appliedAt: 10 });
  const server = overlayReports([], [op({ kind: "work.start", entityId: "t1", payload: { taskType: "wash" } })], urls)[0] as WorkReport;
  const [report] = overlayReports([{ ...server, afterPhotoUrls: [`https://x/${shot.id}.jpg`] }], [shot], urls);
  assert.deepEqual(report.afterPhotoUrls, [`https://x/${shot.id}.jpg`]);
});

test("what was sent is shown until the page was read after it, a refused one is not shown", () => {
  const sent = op({ kind: "note.save", state: "synced", appliedAt: 100 });
  const refused = op({ kind: "note.save", state: "conflict" });
  assert.equal(shownOps([sent, refused], 99).length, 1);
  assert.equal(shownOps([sent, refused], 100).length, 0);
});

test("a trip started offline is the open one, and ends offline", () => {
  const start = op({ kind: "trip.start", entityId: "r1", payload: { odometer: "100" }, view: { plate: "ABC 1234", destination: "الرياض" } });
  const running = overlayTrips(noTrips, [start], "u1", urls);
  assert.equal(running.activeTripId, "r1");
  assert.equal(running.open[0].startOdometerKm, 100);
  assert.equal(running.open[0].purposeVoiceUrl, null);
  const spoken = overlayTrips(noTrips, [{ ...start, files: [{ id: "v1", field: "voice", size: 9, type: "audio/webm", name: "voice" }] }], "u1", urls);
  assert.equal(spoken.open[0].purposeVoiceUrl, `${urls(start.id)}#${start.id}`);
  const done = overlayTrips(noTrips, [start, op({ kind: "trip.end", entityId: "r1", payload: { odometer: "140" } })], "u1", urls);
  assert.equal(done.activeTripId, null);
  assert.equal(done.ended, 1);
  assert.equal(done.page.items[0].endOdometerKm, 140);
  assert.equal(overlayTrips(noTrips, [], "u1", urls), noTrips);
});

test("a second edit of a card is based on the first, not on the old version", () => {
  const card = { id: "c1", updatedAt: "v1", stage: "received" } as unknown as CardSummary;
  assert.deepEqual(cardBase(card, []), { cardId: "c1", updatedAt: "v1" });
  const stage = op({ kind: "card.stage", payload: { cardId: "c1", input: { stage: "diagnosis" } } });
  const photo = op({ kind: "card.photo", payload: { cardId: "c1" } });
  assert.deepEqual(cardBase(card, [stage, photo]), { cardId: "c1", updatedAt: "v1", after: stage.id });
  assert.equal(overlayCardSummary(card, [photo]).onDevice, true);
});

test("a card opened offline leaves the list of new ones once the page has it", () => {
  const create = op({ kind: "card.create", payload: { plate: "ABC 1234", description: "x" }, state: "synced", result: { id: "c9" } });
  assert.equal(newCards([], [create]).length, 1);
  assert.equal(newCards([{ id: "c9" }], [create]).length, 0);
});

test("stock moved offline changes the count until it is sent, and is not counted twice after", () => {
  const item = { id: "i1", quantity: 5, name: "فلتر" } as unknown as InventoryItem;
  const out = op({ kind: "inventory.move", payload: { itemId: "i1", kind: "out", quantity: "2" } });
  assert.equal(overlayItems([item], [out])[0].quantity, 3);
  assert.equal(overlayItems([item], [{ ...out, state: "synced" }])[0].quantity, 5);
});

test("a task started on the device keeps its vehicle, one given up here lets it go", () => {
  const server = [{ id: "t0", plate: "4321 د م ر", taskType: "wash", at: "2026-12-27T06:00:00Z" }];
  const start = op({ kind: "work.start", entityId: "t1", payload: { taskType: "wash" }, view: { vehicle: "1234 ا ب ح" } });
  assert.deepEqual(overlayTaken(server, [start]).map((task) => task.id), ["t0", "t1"]);
  const transfer = (id: string) => op({ kind: "work.fault", entityId: id, view: { transfer: true } });
  assert.deepEqual(overlayTaken(server, [start, transfer("t0"), transfer("t1")]), []);
});
