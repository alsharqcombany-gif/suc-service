import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDecision, parseReviewNote, parseWorkInput, sortForReview, sortWorkers, type WorkReport } from "./model";

// 2026-12-07 12:00 Saudi time.
const NOW = Date.parse("2026-12-07T09:00:00Z");
const valid = { title: "  غسيل   السيارة ", difficulty: "easy", durationMinutes: "45", completedAt: "2026-12-07T11:30", notes: " ", vehicleId: "" };

test("work input: valid form, Saudi time converted to UTC", () => {
  const result = parseWorkInput(valid, NOW);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.value.title, "غسيل السيارة");
    assert.equal(result.value.durationMinutes, 45);
    assert.equal(result.value.completedAt, "2026-12-07T08:30:00.000Z");
    assert.equal(result.value.notes, null);
    assert.equal(result.value.vehicleId, null);
  }
});

test("work input: each invalid field has its own error", () => {
  const bad = (patch: Record<string, unknown>) => { const result = parseWorkInput({ ...valid, ...patch }, NOW); return result.ok ? null : result.error; };
  assert.equal(bad({ title: "x" }), "invalidTitle");
  assert.equal(bad({ difficulty: "trivial" }), "invalidDifficulty");
  assert.equal(bad({ durationMinutes: "0" }), "invalidDuration");
  assert.equal(bad({ durationMinutes: "1441" }), "invalidDuration");
  assert.equal(bad({ durationMinutes: "4.5" }), "invalidDuration");
  assert.equal(bad({ completedAt: "2026-12-07T13:00" }), "invalidCompletedAt", "future");
  assert.equal(bad({ completedAt: "2026-10-01T10:00" }), "invalidCompletedAt", "older than 30 days");
  assert.equal(bad({ completedAt: "2026-02-30T10:00" }), "invalidCompletedAt", "impossible date");
  assert.equal(bad({ completedAt: "yesterday" }), "invalidCompletedAt");
  assert.equal(bad({ notes: "x".repeat(1001) }), "invalidNotes");
  assert.equal(bad({ vehicleId: "not-a-uuid" }), "invalidVehicle");
});

test("review decision and note", () => {
  assert.equal(parseDecision("approved"), "approved");
  assert.equal(parseDecision("pending"), null);
  assert.deepEqual(parseReviewNote("  "), { ok: true, value: null });
  assert.deepEqual(parseReviewNote(" جيد "), { ok: true, value: "جيد" });
  assert.deepEqual(parseReviewNote("x".repeat(501)), { ok: false });
  assert.deepEqual(parseReviewNote(5), { ok: false });
});

test("review order: pending oldest first, then newest decisions; workers with pending work first", () => {
  const report = (id: string, status: WorkReport["status"], createdAt: string, reviewedAt: string | null = null): WorkReport => ({
    id, workerId: "w", title: id, difficulty: "easy", durationMinutes: 10, completedAt: createdAt, notes: null, vehicle: null,
    status, reviewNote: null, reviewedBy: null, reviewedAt, createdAt, photoUrl: null,
  });
  const sorted = sortForReview([
    report("decided-old", "approved", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"),
    report("pending-new", "pending", "2026-12-06T00:00:00Z"),
    report("decided-new", "rejected", "2026-12-01T00:00:00Z", "2026-12-05T00:00:00Z"),
    report("pending-old", "pending", "2026-12-03T00:00:00Z"),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["pending-old", "pending-new", "decided-new", "decided-old"]);
  const workers = sortWorkers([
    { id: "a", name: "Zaid", branch: null, pending: 0, total: 3 },
    { id: "b", name: "Ali", branch: null, pending: 0, total: 0 },
    { id: "c", name: "Omar", branch: null, pending: 2, total: 2 },
  ], "en");
  assert.deepEqual(workers.map((worker) => worker.id), ["c", "b", "a"]);
});
