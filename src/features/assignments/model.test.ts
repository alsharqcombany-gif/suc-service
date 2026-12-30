import { test } from "node:test";
import assert from "node:assert/strict";
import { waitsForShift, awaitsAcceptance, canAccept, canAdvance, canHold, canResume, countByStage, countByStatus, handover, startsLater, taskStage, NO_HOLDS, dueCounts, mustAccept, nextStatus, parseAssignmentInput, parseDueAt, parseTransportInput, sortAssignments, type AssignedTask } from "./model";

const BRANCH = "11111111-1111-4111-8111-111111111111";
const ALI = "22222222-2222-4222-8222-222222222222";
const SARA = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";

test("parseAssignmentInput accepts a description with optional type and backup", () => {
  const minimal = parseAssignmentInput({ branchId: BRANCH, assigneeId: ALI, description: "  نظّف   المستودع  " });
  assert.deepEqual(minimal, { ok: true, value: { branchId: BRANCH, assigneeId: ALI, backupId: null, taskType: null, description: "نظّف المستودع", vehicleId: null, dueAt: null, scheduledAt: null, multiDay: false, durationMinutes: null, location: null } });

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
  assert.deepEqual(parseAssignmentInput({ ...base, vehicleId: "not-a-uuid" }), { ok: false, error: "invalidVehicle" });
});

test("parseAssignmentInput: an optional vehicle is normalized (2026-12-10)", () => {
  const VEHICLE = "55555555-5555-4555-8555-555555555555";
  const parsed = parseAssignmentInput({ branchId: BRANCH, assigneeId: ALI, description: "انقل المركبة", vehicleId: VEHICLE.toUpperCase() });
  assert.equal(parsed.ok && parsed.value.vehicleId, VEHICLE);
  const none = parseAssignmentInput({ branchId: BRANCH, assigneeId: ALI, description: "انقل المركبة", vehicleId: "" });
  assert.equal(none.ok && none.value.vehicleId, null);
});

test("parseTransportInput: card, driver and description are required", () => {
  const CARD = "66666666-6666-4666-8666-666666666666";
  assert.deepEqual(parseTransportInput({ cardId: CARD, driverId: ALI.toUpperCase(), description: "  إلى   الورشة " }), { ok: true, value: { cardId: CARD, driverId: ALI, description: "إلى الورشة" } });
  assert.deepEqual(parseTransportInput({ cardId: "x", driverId: ALI, description: "ok" }), { ok: false, error: "notFound" });
  assert.deepEqual(parseTransportInput({ cardId: CARD, driverId: "", description: "ok" }), { ok: false, error: "invalidAssignee" });
  assert.deepEqual(parseTransportInput({ cardId: CARD, driverId: ALI, description: "x" }), { ok: false, error: "invalidDescription" });
});

function task(id: string, status: AssignedTask["status"], createdAt: string, completedAt: string | null = null): AssignedTask {
  return {
    id, branchId: BRANCH, branch: "الدمام", taskType: null, taskTypeNames: null, description: id,
    assigneeId: ALI, assignee: "Ali", backupId: SARA, backup: "Sara", status, createdBy: "Admin", createdAt,
    startedAt: null, startedBy: null, startedById: null, completedAt, completedBy: null, dueAt: null, vehicleId: null, plate: null, cardNumber: null, acceptBy: null, acceptedAt: null, awaitsShift: false, startsAt: null, multiDay: false, durationMinutes: null, location: null, scheduledAt: null, hold: NO_HOLDS,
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

test("a Worker or Driver accepts a task the Admin assigned; a Supervisor does not have to (2026-12-20)", () => {
  assert.deepEqual([mustAccept("worker"), mustAccept("driver"), mustAccept("supervisor"), mustAccept(null)], [true, true, false, false]);
  const offered = { ...task("a", "new", "2026-12-20T08:00:00Z"), acceptBy: "2026-12-20T08:10:00Z" };
  assert.equal(canAccept(offered, ALI), true);
  assert.equal(canAccept(offered, SARA), false, "the backup person accepts by starting it");
  assert.equal(awaitsAcceptance({ ...offered, acceptedAt: "2026-12-20T08:02:00Z" }), false);
  assert.equal(awaitsAcceptance({ ...offered, status: "in_progress" }), false);
  assert.equal(awaitsAcceptance({ ...offered, acceptBy: null }), false, "tasks from before need no acceptance");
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

test("parseDueAt: optional, Saudi time, at least 5 minutes and at most a year ahead (2026-12-12)", () => {
  const now = Date.UTC(2026, 11, 12, 9, 0); // 12:00 in Riyadh
  assert.equal(parseDueAt(undefined, now), null);
  assert.equal(parseDueAt("", now), null);
  assert.equal(parseDueAt("2026-12-12T15:30", now), "2026-12-12T12:30:00.000Z", "read as Saudi time (UTC+3)");
  assert.equal(parseDueAt("2026-12-12T12:03", now), undefined, "less than 5 minutes ahead");
  assert.equal(parseDueAt("2026-12-11T15:30", now), undefined, "in the past");
  assert.equal(parseDueAt("2028-01-01T10:00", now), undefined, "more than a year ahead");
  assert.equal(parseDueAt("2026-02-30T10:00", now), undefined, "not a real date");
  assert.equal(parseDueAt(42, now), undefined);
  const base = { branchId: BRANCH, assigneeId: ALI, description: "ok" };
  assert.deepEqual(parseAssignmentInput({ ...base, dueAt: "yesterday" }, now), { ok: false, error: "invalidDueDate" });
  const parsed = parseAssignmentInput({ ...base, dueAt: "2026-12-13T08:00" }, now);
  assert.equal(parsed.ok && parsed.value.dueAt, "2026-12-13T05:00:00.000Z");
});

test("Worker due-today counts open tasks due on today's Saudi day, and overdue ones (2026-12-13)", () => {
  const now = Date.parse("2026-12-13T09:00:00Z"); // 12:00 in Riyadh
  const task = (status: "new" | "in_progress" | "completed", dueAt: string | null) => ({ status, dueAt });
  const counts = dueCounts([
    task("new", "2026-12-13T18:00:00Z"), // today 21:00 Riyadh, not yet due
    task("in_progress", "2026-12-13T06:00:00Z"), // today 09:00 Riyadh, already late
    task("completed", "2026-12-13T10:00:00Z"), // done: ignored
    task("new", "2026-12-13T21:30:00Z"), // 00:30 tomorrow in Riyadh: not today
    task("new", "2026-12-10T09:00:00Z"), // earlier day: overdue only
    task("new", null),
  ], now);
  assert.deepEqual(counts, { dueToday: 2, overdue: 2 });
});

test("a multi-day maintenance task is marked only by an explicit choice", () => {
  const base = { branchId: BRANCH, assigneeId: ALI, description: "Rebuild the engine" };
  for (const [multiDay, expected] of [[true, true], ["true", false], [undefined, false]] as const) {
    const parsed = parseAssignmentInput({ ...base, multiDay });
    assert.equal(parsed.ok && parsed.value.multiDay, expected);
  }
});

test("only the responsible person waits for their shift; the backup may step in", () => {
  const waiting = { ...task("a", "new", "2026-12-20T08:00:00Z"), awaitsShift: true };
  assert.deepEqual([waitsForShift(waiting, ALI), waitsForShift(waiting, SARA), waitsForShift({ ...waiting, awaitsShift: false }, ALI)], [true, false, false]);
});

test("the Admin's time for a task is optional, 5 to 1440 whole minutes", () => {
  const base = { branchId: BRANCH, assigneeId: ALI, description: "Deliver the van" };
  for (const [durationMinutes, expected] of [["", null], [undefined, null], ["30", 30], [45, 45], ["1440", 1440]] as const) {
    const parsed = parseAssignmentInput({ ...base, durationMinutes });
    assert.equal(parsed.ok && parsed.value.durationMinutes, expected);
  }
  for (const durationMinutes of ["4", "1441", "10.5", "abc", -5]) assert.deepEqual(parseAssignmentInput({ ...base, durationMinutes }), { ok: false, error: "invalidDuration" });
});

test("the live stage follows the start time, shift, acceptance, hold and status by itself", () => {
  const now = Date.parse("2026-12-20T08:01:00.000Z");
  const base = task("a", "new", "2026-12-20T08:00:00.000Z");
  assert.equal(taskStage(base, now), "not_started", "no acceptance needed");
  assert.equal(taskStage({ ...base, awaitsShift: true }, now), "awaiting_shift");
  assert.equal(taskStage({ ...base, acceptBy: "2026-12-20T08:10:00.000Z" }, now), "awaiting_acceptance");
  assert.equal(taskStage({ ...base, acceptBy: "2026-12-20T08:10:00.000Z", acceptedAt: "2026-12-20T08:05:00.000Z" }, now), "not_started", "accepted, not started");
  const scheduled = { ...base, scheduledAt: "2026-12-20T10:00:00.000Z", awaitsShift: true };
  assert.equal(taskStage(scheduled, now), "scheduled", "its start time has not come");
  assert.equal(taskStage(scheduled, Date.parse("2026-12-20T10:00:01.000Z")), "awaiting_shift", "then it waits to be offered");
  const running = task("b", "in_progress", "2026-12-20T08:00:00.000Z");
  assert.equal(taskStage(running, now), "in_progress");
  assert.equal(taskStage({ ...running, hold: { ...NO_HOLDS, paused: true } }, now), "on_hold");
  assert.equal(taskStage(task("c", "completed", "2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z"), now), "completed");
  assert.deepEqual(countByStage([base, scheduled, running, { ...running, hold: { ...NO_HOLDS, paused: true } }], now), { scheduled: 1, awaiting_shift: 0, awaiting_acceptance: 0, not_started: 1, in_progress: 1, on_hold: 1, completed: 0, auto_closed: 0 });
});

test("a task the system closed when its time ran out is not shown as completed", () => {
  const closed = { ...task("c", "completed", "2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z"), autoClosed: true };
  const now = Date.parse("2026-12-20T10:00:00.000Z");
  assert.equal(taskStage(closed, now), "auto_closed");
  assert.equal(countByStage([closed], now).completed, 0);
  assert.equal(nextStatus(closed.status), null, "nothing is left to do on it");
});

test("a start time: nobody starts the task before it; only a new task waits", () => {
  const at = Date.parse("2026-12-20T09:00:00.000Z");
  const scheduled = { ...task("a", "new", "2026-12-20T08:00:00.000Z"), scheduledAt: "2026-12-20T10:00:00.000Z" };
  assert.equal(startsLater(scheduled, at), true);
  assert.equal(startsLater(scheduled, Date.parse("2026-12-20T10:00:00.000Z")), false, "from the start time on");
  assert.equal(startsLater({ ...scheduled, status: "in_progress" }, at), false);
  assert.equal(startsLater(task("b", "new", "2026-12-20T08:00:00.000Z"), at), false, "no start time: as before");
});

test("only the person carrying out a task in progress holds and resumes it", () => {
  const running = { ...task("a", "in_progress", "2026-12-20T08:00:00.000Z"), startedById: ALI };
  assert.equal(canHold(running, ALI), true);
  assert.equal(canHold(running, SARA), false, "not the backup person who did not start it");
  assert.equal(canHold(running, OTHER), false, "never someone else's task");
  assert.equal(canHold({ ...running, status: "new" }, ALI), false, "only in progress");
  assert.equal(canHold({ ...running, hold: { ...NO_HOLDS, paused: true } }, ALI), false, "already on hold");
  assert.equal(canHold({ ...running, hold: { ...NO_HOLDS, requested: true } }, ALI), false, "a request waits");
  assert.equal(canResume({ ...running, hold: { ...NO_HOLDS, paused: true } }, ALI), true);
  assert.equal(canResume({ ...running, hold: { ...NO_HOLDS, paused: true } }, OTHER), false);
  assert.equal(canResume(running, ALI), false, "nothing to resume");
});

test("parseAssignmentInput: an optional start time, ahead and before the due date", () => {
  const now = Date.parse("2026-12-20T06:00:00.000Z");
  const base = { branchId: BRANCH, assigneeId: ALI, description: "نظف" };
  const ok = parseAssignmentInput({ ...base, scheduledAt: "2026-12-20T12:00" }, now);
  assert.equal(ok.ok && ok.value.scheduledAt, "2026-12-20T09:00:00.000Z", "Saudi time");
  assert.equal(parseAssignmentInput(base, now).ok && (parseAssignmentInput(base, now) as { ok: true; value: { scheduledAt: string | null } }).value.scheduledAt, null);
  assert.deepEqual(parseAssignmentInput({ ...base, scheduledAt: "2026-12-20T08:00" }, now), { ok: false, error: "invalidStartTime" }, "in the past");
  assert.deepEqual(parseAssignmentInput({ ...base, scheduledAt: "2026-12-20T12:00", dueAt: "2026-12-20T11:00" }, now), { ok: false, error: "invalidStartTime" }, "after the due date");
  assert.deepEqual(parseAssignmentInput({ ...base, scheduledAt: "2026-12-20T12:00", dueAt: "2026-12-20T12:00" }, now), { ok: false, error: "invalidStartTime" }, "at the due date");
  assert.equal(parseAssignmentInput({ ...base, scheduledAt: "2026-12-20T12:00", dueAt: "2026-12-20T13:00" }, now).ok, true);
});

test("parseAssignmentInput: an optional place on the map", () => {
  const base = { branchId: BRANCH, assigneeId: ALI, description: "نظف" };
  const ok = parseAssignmentInput({ ...base, location: { lat: 26.42069912, lng: 50.08879991 } });
  assert.deepEqual(ok.ok && ok.value.location, { lat: 26.420699, lng: 50.0888 });
  const none = parseAssignmentInput({ ...base, location: null });
  assert.equal(none.ok && none.value.location, null);
  for (const location of ["26.4,50.1", {}, { lat: 26.4 }, { lat: "26.4", lng: "50.1" }, { lat: NaN, lng: 50 }, { lat: 86, lng: 50 }, { lat: 26, lng: 181 }]) {
    assert.deepEqual(parseAssignmentInput({ ...base, location }), { ok: false, error: "invalidLocation" });
  }
});

test("a task handed to someone else, or carried out by the backup person, says so", () => {
  const base = task("a", "in_progress", "2026-12-20T08:00:00.000Z");
  assert.equal(handover({ ...base, startedById: ALI }), null);
  assert.equal(handover({ ...base, startedById: SARA }), "backup");
  assert.equal(handover({ ...task("b", "new", "2026-12-20T08:00:00.000Z"), reassigned: true }), "reassigned");
});
