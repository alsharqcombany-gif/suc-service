import { test } from "node:test";
import assert from "node:assert/strict";
import { filterSaved, isSavedKind, sortSaved, type SavedEntry } from "./model";

test("saved kinds: only vehicles and maintenance cards", () => {
  assert.equal(isSavedKind("vehicle"), true);
  assert.equal(isSavedKind("maintenance_card"), true);
  assert.equal(isSavedKind("branch"), false);
  assert.equal(isSavedKind(1), false);
});

test("saved entries: newest first, filtered by kind", () => {
  const entries: SavedEntry[] = [
    { kind: "vehicle", id: "a", savedAt: "2026-12-01T00:00:00Z", plate: "A", branchId: null, branch: null, status: "operational", description: null },
    { kind: "maintenance_card", id: "b", savedAt: "2026-12-03T00:00:00Z", number: 1001, title: "x", plate: "A", branch: null, stage: "detected", updatedAt: "2026-12-03T00:00:00Z" },
  ];
  assert.deepEqual(sortSaved(entries).map((entry) => entry.id), ["b", "a"]);
  assert.deepEqual(filterSaved(entries, "vehicle").map((entry) => entry.id), ["a"]);
  assert.equal(filterSaved(entries, "all").length, 2);
});
