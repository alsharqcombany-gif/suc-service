import { test } from "node:test";
import assert from "node:assert/strict";
import { taskAlertsFor, type TaskAlertInput } from "./alerts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 9);
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();
const ADMIN = "admin-id";
const ALI = "ali-id";
const SARA = "sara-id";
const task = (overrides: Partial<TaskAlertInput> = {}): TaskAlertInput => ({
  status: "new", createdBy: ADMIN, assigneeId: ALI, backupId: SARA, startedAt: null, completedAt: null, dueAt: null, ...overrides,
});

test("the assigner hears when a task starts and completes; nobody hears about their own step", () => {
  const since = T0 - 24 * HOUR;
  const started = task({ status: "in_progress", startedAt: at(1) });
  assert.deepEqual(taskAlertsFor(ADMIN, started, T0 + 2 * HOUR, since), [{ kind: "started", priority: "normal", at: T0 + HOUR }]);
  assert.deepEqual(taskAlertsFor(ALI, started, T0 + 2 * HOUR, since), []);
  const done = task({ status: "completed", startedAt: at(1), completedAt: at(3) });
  assert.deepEqual(taskAlertsFor(ADMIN, done, T0 + 4 * HOUR, since).map((alert) => alert.kind), ["started", "completed"]);
  assert.deepEqual(taskAlertsFor(ADMIN, done, T0 + 4 * HOUR, T0 + 2 * HOUR).map((alert) => alert.kind), ["completed"], "older events drop out of the window");
});

test("a task past its due date and not completed is late for the assigner, the responsible and the backup person", () => {
  const late = task({ dueAt: at(5) });
  assert.deepEqual(taskAlertsFor(ADMIN, late, T0 + 4 * HOUR, 0), []);
  for (const reader of [ADMIN, ALI, SARA]) assert.deepEqual(taskAlertsFor(reader, late, T0 + 5 * HOUR, 0), [{ kind: "late", priority: "urgent", at: T0 + 5 * HOUR }], reader);
  assert.deepEqual(taskAlertsFor("someone-else", late, T0 + 6 * HOUR, 0), []);
  assert.deepEqual(taskAlertsFor(ADMIN, task({ dueAt: at(5), status: "completed", startedAt: at(1), completedAt: at(6) }), T0 + 7 * HOUR, T0 + 6.5 * HOUR), [], "completed late: no longer late");
});
