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
  status: "new", createdBy: ADMIN, assigneeId: ALI, backupId: SARA, startedAt: null, completedAt: null, dueAt: null, acceptBy: null, acceptedAt: null, createdAt: at(-24), startsAt: null, ...overrides,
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

test("only the person asked to accept a task gets the offer: urgent until accepted, then an ordinary notice (2026-12-20)", () => {
  const since = T0 - 24 * HOUR;
  const offered = task({ acceptBy: new Date(T0 + 10 * 60_000).toISOString() });
  assert.deepEqual(taskAlertsFor(ALI, offered, T0, since), [{ kind: "offer", priority: "urgent", at: T0 }]);
  assert.deepEqual(taskAlertsFor(SARA, offered, T0, since), []);
  assert.deepEqual(taskAlertsFor(ADMIN, offered, T0, since), []);
  const accepted = { ...offered, acceptedAt: at(0.1) };
  assert.deepEqual(taskAlertsFor(ALI, accepted, T0 + HOUR, since), [{ kind: "offer", priority: "normal", at: T0 }]);
  assert.deepEqual(taskAlertsFor(ALI, accepted, T0 + 48 * HOUR, T0 + 24 * HOUR), [], "an old accepted offer is gone");
  assert.deepEqual(taskAlertsFor(ALI, { ...accepted, status: "in_progress" }, T0 + HOUR, since), []);
});

test("the responsible and backup person are reminded 30 minutes before a task is due, then it is late", () => {
  const due = task({ dueAt: at(5) });
  for (const reader of [ALI, SARA]) {
    assert.deepEqual(taskAlertsFor(reader, due, T0 + 4 * HOUR, 0), [], "not yet");
    assert.deepEqual(taskAlertsFor(reader, due, T0 + 4.6 * HOUR, 0), [{ kind: "dueSoon", priority: "normal", at: T0 + 4.5 * HOUR }], reader);
    assert.deepEqual(taskAlertsFor(reader, due, T0 + 5 * HOUR, 0).map((alert) => alert.kind), ["late"], "the reminder gives way to the late alert");
  }
  assert.deepEqual(taskAlertsFor(ADMIN, due, T0 + 4.6 * HOUR, 0), [], "the assigner is not reminded");
  assert.deepEqual(taskAlertsFor(ALI, task({ dueAt: at(5), status: "completed", startedAt: at(1), completedAt: at(4.4) }), T0 + 4.6 * HOUR, T0 + 4.5 * HOUR), [], "completed: no reminder");
  const soon = task({ createdAt: at(4.8), dueAt: at(5) });
  assert.deepEqual(taskAlertsFor(ALI, soon, T0 + 4.9 * HOUR, 0), [{ kind: "dueSoon", priority: "normal", at: T0 + 4.8 * HOUR }], "never dated before the task existed");
});

test("a task waiting for the responsible person's shift reminds them 30 minutes before it begins", () => {
  const waiting = task({ startsAt: at(8) });
  assert.deepEqual(taskAlertsFor(ALI, waiting, T0 + 7 * HOUR, 0), []);
  assert.deepEqual(taskAlertsFor(ALI, waiting, T0 + 7.75 * HOUR, 0), [{ kind: "startsSoon", priority: "normal", at: T0 + 7.5 * HOUR }]);
  assert.deepEqual(taskAlertsFor(ALI, waiting, T0 + 8 * HOUR, 0), [], "from the shift on, the offer takes over");
  assert.deepEqual(taskAlertsFor(SARA, waiting, T0 + 7.75 * HOUR, 0), [], "the backup person is not told");
});

test("a start time set by the Admin reminds the responsible person 30 minutes before, whatever their role", () => {
  const scheduled = task({ startsAt: at(3) });
  assert.deepEqual(taskAlertsFor(ALI, scheduled, T0 + 2.6 * HOUR, 0), [{ kind: "startsSoon", priority: "normal", at: T0 + 2.5 * HOUR }]);
  assert.deepEqual(taskAlertsFor(ALI, { ...scheduled, status: "in_progress", startedAt: at(3) }, T0 + 3.1 * HOUR, 0), [], "started: no reminder");
});

test("a task the system closed: its assigner and whoever started it are told so, and nobody that it was completed", () => {
  const closed = task({ status: "completed", startedAt: at(1), startedBy: ALI, completedAt: at(2.5), autoClosed: true });
  const kinds = (reader: string) => taskAlertsFor(reader, closed, T0 + 4 * HOUR, 0).map((alert) => alert.kind);
  assert.deepEqual(kinds(ADMIN), ["started", "autoClosed"]);
  assert.deepEqual(kinds(ALI), ["autoClosed"]);
  assert.deepEqual(kinds(SARA), [], "the backup person did not start it");
  assert.deepEqual(taskAlertsFor(ALI, closed, T0 + 4 * HOUR, T0 + 3 * HOUR), [], "an old one drops out of the window");
});
