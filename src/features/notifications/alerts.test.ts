import { test } from "node:test";
import assert from "node:assert/strict";
import { cardAlertFor, cardAudienceOf, taskAlertsFor, type TaskAlertInput } from "./alerts";
import type { EscalationInput } from "../monitor/escalation";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 9);
const at = (hours: number) => new Date(T0 + hours * HOUR).toISOString();
const card = (overrides: Partial<EscalationInput> = {}): EscalationInput => ({ stage: "in_progress", dueAt: null, lastActivityAt: at(0), requests: [], ...overrides });

test("each role has its own card audience; Worker and Driver get no card alerts", () => {
  assert.equal(cardAudienceOf("admin"), "admin");
  assert.equal(cardAudienceOf("developer"), "admin");
  assert.equal(cardAudienceOf("followup"), "followup");
  assert.equal(cardAudienceOf("supervisor"), "supervisor");
  assert.equal(cardAudienceOf("worker"), null);
  assert.equal(cardAudienceOf("driver"), null);
  assert.equal(cardAudienceOf(null), null);
});

test("an idle card warns the supervisor first, then Follow-up, then the Admin", () => {
  const input = card();
  const stages = (hours: number) => ({
    supervisor: cardAlertFor("supervisor", input, T0 + hours * HOUR)?.kind ?? null,
    followup: cardAlertFor("followup", input, T0 + hours * HOUR)?.kind ?? null,
    admin: cardAlertFor("admin", input, T0 + hours * HOUR)?.kind ?? null,
  });
  assert.deepEqual(stages(23), { supervisor: null, followup: null, admin: null });
  assert.deepEqual(stages(24), { supervisor: "due_soon", followup: null, admin: null }, "24 h: reminder to the supervisor only");
  assert.deepEqual(stages(48), { supervisor: "late", followup: "request_update", admin: null }, "48 h: supervisor late, Follow-up asked to request an update");
  assert.deepEqual(stages(72), { supervisor: "escalated", followup: "escalated", admin: "escalated" }, "72 h: escalated to the Admin");
});

test("card alert details: priority, stage time (unread again per stage), deadline, reason", () => {
  const input = card();
  const reminder = cardAlertFor("supervisor", input, T0 + 30 * HOUR)!;
  assert.deepEqual(reminder, { kind: "due_soon", priority: "normal", at: T0 + 24 * HOUR, deadline: at(48), reason: null });
  const followup = cardAlertFor("followup", input, T0 + 50 * HOUR)!;
  assert.deepEqual(followup, { kind: "request_update", priority: "urgent", at: T0 + 48 * HOUR, deadline: at(72), reason: null });
  const admin = cardAlertFor("admin", input, T0 + 80 * HOUR)!;
  assert.deepEqual(admin, { kind: "escalated", priority: "urgent", at: T0 + 72 * HOUR, deadline: null, reason: "no_followup_request" });
});

test("a due date brings the reminder forward; closed cards and fresh activity raise nothing", () => {
  const due = card({ dueAt: at(10) });
  assert.equal(cardAlertFor("supervisor", due, T0)?.kind, "due_soon", "due in 10 h: reminded at once");
  assert.equal(cardAlertFor("supervisor", due, T0 + 10 * HOUR)?.kind, "late");
  assert.equal(cardAlertFor("supervisor", card({ stage: "closed" }), T0 + 100 * HOUR), null);
  assert.equal(cardAlertFor("supervisor", card({ lastActivityAt: at(60) }), T0 + 70 * HOUR), null, "activity restarts the cycle");
});

test("after Follow-up requests an update, the supervisor relies on the direct notification and Follow-up waits", () => {
  const requested = card({ requests: [at(50)] });
  assert.equal(cardAlertFor("supervisor", requested, T0 + 60 * HOUR), null);
  assert.equal(cardAlertFor("followup", requested, T0 + 60 * HOUR), null);
  assert.equal(cardAlertFor("admin", requested, T0 + 60 * HOUR), null);
  const ignored = cardAlertFor("admin", requested, T0 + 74 * HOUR)!;
  assert.equal(ignored.kind, "escalated");
  assert.equal(ignored.reason, "no_supervisor_response");
});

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
