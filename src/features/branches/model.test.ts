import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeName, parseBranchInput, sameName, supervisorTakenBy, toggledStatus } from "./model";

const id = "4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f";
const base = { id: "", name: "عرعر الخمسين", region: "north", status: "active", supervisorId: "", maintenanceCenterName: "", expectedUpdatedAt: "" };

test("accepts a new branch and normalizes text", () => {
  const result = parseBranchInput({ ...base, name: "  عرعر   الخمسين ", maintenanceCenterName: "  مركز  عرعر " });
  assert.ok("branch" in result);
  assert.equal(result.branch.id, null);
  assert.equal(result.branch.name, "عرعر الخمسين");
  assert.equal(result.branch.maintenanceCenterName, "مركز عرعر");
  assert.equal(result.branch.supervisorId, null);
});

test("rejects unknown regions and statuses", () => {
  assert.deepEqual(parseBranchInput({ ...base, region: "mars" }), { error: "invalid" });
  assert.deepEqual(parseBranchInput({ ...base, status: "deleted" }), { error: "invalid" });
});

test("accepts the inactive status", () => {
  assert.ok("branch" in parseBranchInput({ ...base, status: "inactive" }));
});

test("rejects names outside 2–100 characters", () => {
  assert.deepEqual(parseBranchInput({ ...base, name: " a " }), { error: "invalid" });
  assert.deepEqual(parseBranchInput({ ...base, name: "x".repeat(101) }), { error: "invalid" });
});

test("an edit needs a valid id and its loaded updated_at", () => {
  assert.deepEqual(parseBranchInput({ ...base, id }), { error: "invalid" });
  assert.deepEqual(parseBranchInput({ ...base, id: "not-a-uuid", expectedUpdatedAt: "2026-12-05T10:00:00Z" }), { error: "invalid" });
  const ok = parseBranchInput({ ...base, id, expectedUpdatedAt: "2026-12-05T10:00:00.123456+00:00" });
  assert.ok("branch" in ok);
  assert.equal(ok.branch.id, id);
});

test("rejects a malformed supervisor id", () => {
  assert.deepEqual(parseBranchInput({ ...base, supervisorId: "'; drop table branches;--" }), { error: "invalidSupervisor" });
  assert.ok("branch" in parseBranchInput({ ...base, supervisorId: id }));
});

test("name comparison ignores case and spacing", () => {
  assert.equal(normalizeName("  a   b "), "a b");
  assert.equal(sameName("Central  Workshop", "central workshop"), true);
  assert.equal(sameName("مركز عرعر", "مركز سكاكا"), false);
});

test("toggle maps to active/inactive", () => {
  assert.equal(toggledStatus(true), "active");
  assert.equal(toggledStatus(false), "inactive");
});

test("one supervisor per branch: another branch's supervisor is taken; the branch's own is not", () => {
  const branches = [{ id: "b1", supervisorId: "s1" }, { id: "b2", supervisorId: null }];
  assert.equal(supervisorTakenBy(branches, "s1", "b2")?.id, "b1");
  assert.equal(supervisorTakenBy(branches, "s1", null)?.id, "b1");
  assert.equal(supervisorTakenBy(branches, "s1", "b1"), null);
  assert.equal(supervisorTakenBy(branches, "s2", "b2"), null);
  assert.equal(supervisorTakenBy(branches, null, "b2"), null);
});
