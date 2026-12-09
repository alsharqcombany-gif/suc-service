import { test } from "node:test";
import assert from "node:assert/strict";
import { canAdvance, countByStatus, nextStatus, parseAssignmentInput, sortAssignments, type AssignedTask } from "./model";

const BRANCH = "11111111-1111-4111-8111-111111111111";
const ALI = "22222222-2222-4222-8222-222222222222";
const SARA = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

test("parseAssignmentInput accepts a description with optional type and backup", () => {
  const minimal = parseAssignmentInput({ branchId: BRANCH, assigneeId: ALI, description: "  نظّف   المستودع  " });
  assert.deepEqual(minimal, { ok: true, value: { branchId: BRANCH, assigneeId: ALI, backupId: null, taskType: null, description: "نظّف المستودع" } });

  const full = parseAssignmentInput({ branchId: BRANCH.toUpperCase(), assigneeId: ALI, backupId: SARA, taskType: "standard_wash", description: "Wash the van" });
  assert.equal(full.ok, true);
  if (full.ok) {
    assert.equal(full.value.branchId, BRANCH);
    assert.equal(full.value.backupId, SARA);
    assert.equal(full.value.taskType, "standard_wash");
  }
  const custom = parseAssignmentInput({ branchId: BRANCH, assigneeId: ALI, taskType: `custom_${"a".repeat(32)}`, description: "ok" });
  assert.equal(custom.ok, true);
});

test("parseAssignmentInput rejects bad input", () => {
  const base = { branchId: BRANCH, assigneeId: ALI, description: "Do it" };
  assert.deepEqual(parseAssignmentInput({ ...base, branchId: "x" }), { ok: false, error: "notTeamMember" });
  assert.deepEqual(parseAssignmentInput({ ...base, assigneeId: "" }), { ok: false, error: "invalidAssignee" });
  assert.deepEqual(parseAssignmentInput({ ...base, backupId: ALI }), { ok: false, error: "invalidBackup" });
  assert.deepEqual(parseAssignmentInput({ ...base, backupId: "nope" }), { ok: false, error: "invalidBackup" });
  assert.deepEqual(parseAssignmentInput({ ...base, taskType: "drop table" }), { ok: false, error: "invalidTaskType" });
  assert.deepEqual(parseAssignmentInput({ ...base, description: " a " }), { ok: false, error: "invalidDescription" });
  assert.deepEqual(parseAssignmentInput({ ...base, description: "x".repeat(1001) }), { ok: false, error: "invalidDescription" });
  assert.deepEqual(parseAssignmentInput({ ...base, description: 42 }), { ok: false, error: "invalidDescription" });
});

function task(id: string, status: AssignedTask["status"], createdAt: string, completedAt: string | null = null): AssignedTask {
  return {
    id, branchId: BRANCH, branch: "الدمام", taskType: null, taskTypeNames: null, description: id,
    assigneeId: ALI, assignee: "Ali", backupId: SARA, backup: "Sara", status, createdBy: "Admin", createdAt,
    startedAt: null, startedBy: null, completedAt, completedBy: null,
  };
}

test("statuses move one step forward, only by the responsible or backup person", () => {
  assert.equal(nextStatus("new"), "in_progress");
  assert.equal(nextStatus("in_progress"), "completed");
  assert.equal(nextStatus("completed"), null);
  const open = task("a", "new", "2026-12-09T08:00:00Z");
  assert.equal(canAdvance(open, ALI), true);
  assert.equal(canAdvance(open, SARA), true);
  assert.equal(canAdvance(open, OTHER), false);
  assert.equal(canAdvance({ ...open, status: "completed" }, ALI), false);
  assert.equal(canAdvance({ ...open, backupId: null }, SARA), false);
});

test("sortAssignments lists open tasks oldest first, then completed newest first; countByStatus counts", () => {
  const tasks = [
    task("done-old", "completed", "2026-12-01T08:00:00Z", "2026-12-02T08:00:00Z"),
    task("progress", "in_progress", "2026-12-03T08:00:00Z"),
    task("new-late", "new", "2026-12-08T08:00:00Z"),
    task("done-new", "completed", "2026-12-01T08:00:00Z", "2026-12-07T08:00:00Z"),
    task("new-early", "new", "2026-12-04T08:00:00Z"),
  ];
  assert.deepEqual(sortAssignments(tasks).map((item) => item.id), ["new-early", "new-late", "progress", "done-new", "done-old"]);
  assert.deepEqual(countByStatus(tasks), { new: 2, in_progress: 1, completed: 2 });
});
