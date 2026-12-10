import { test } from "node:test";
import assert from "node:assert/strict";
import { canRequestUpdate, cardEscalation } from "./escalation";

const H = 3_600_000;
const T0 = Date.parse("2026-12-01T00:00:00Z");
const at = (hours: number) => new Date(T0 + hours * H).toISOString();
const base = { stage: "in_progress", dueAt: null, lastActivityAt: at(0), requests: [] as string[] };

test("on track until 48 h without activity; closed cards never escalate", () => {
  assert.equal(cardEscalation(base, T0 + 47 * H).status, "on_track");
  assert.equal(cardEscalation({ ...base, stage: "closed" }, T0 + 500 * H).status, "on_track");
});

test("supervisor late, then Follow-up has 24 h before escalation", () => {
  assert.deepEqual(cardEscalation(base, T0 + 50 * H), { status: "awaiting_followup", lateSince: at(48), deadline: at(72) });
  assert.deepEqual(cardEscalation(base, T0 + 72 * H), { status: "escalated", reason: "no_followup_request", lateSince: at(48), requestedAt: null, since: at(72) });
});

test("a passed due date makes the supervisor late before 48 h", () => {
  const state = cardEscalation({ ...base, dueAt: at(10) }, T0 + 12 * H);
  assert.deepEqual(state, { status: "awaiting_followup", lateSince: at(10), deadline: at(34) });
  // Activity after the due date: back to the 48 h idle rule.
  assert.equal(cardEscalation({ ...base, dueAt: at(10), lastActivityAt: at(11) }, T0 + 20 * H).status, "on_track");
});

test("after a request the supervisor has 24 h; no response escalates", () => {
  const input = { ...base, requests: [at(60)] };
  assert.deepEqual(cardEscalation(input, T0 + 70 * H), { status: "awaiting_supervisor", lateSince: at(48), requestedAt: at(60), deadline: at(84) });
  assert.deepEqual(cardEscalation(input, T0 + 84 * H), { status: "escalated", reason: "no_supervisor_response", lateSince: at(48), requestedAt: at(60), since: at(84) });
});

test("supervisor activity after the request resets the cycle", () => {
  assert.equal(cardEscalation({ ...base, lastActivityAt: at(65), requests: [at(60)] }, T0 + 90 * H).status, "on_track");
});

test("a request after Follow-up's deadline does not undo the escalation", () => {
  const state = cardEscalation({ ...base, requests: [at(80)] }, T0 + 85 * H);
  assert.equal(state.status, "escalated");
  assert.equal(state.status === "escalated" && state.reason, "no_followup_request");
  assert.equal(canRequestUpdate(state, "in_progress"), false);
});

test("an early request (before the supervisor is late) still starts the response clock", () => {
  const state = cardEscalation({ ...base, requests: [at(5)] }, T0 + 10 * H);
  assert.equal(state.status, "awaiting_supervisor");
  assert.equal(canRequestUpdate(state, "in_progress"), false);
});

test("Follow-up can request on open cards without an unanswered request", () => {
  assert.equal(canRequestUpdate(cardEscalation(base, T0 + H), "in_progress"), true);
  assert.equal(canRequestUpdate(cardEscalation(base, T0 + 100 * H), "in_progress"), true);
  assert.equal(canRequestUpdate({ status: "on_track" }, "closed"), false);
});

test("input: requests split from other activity, latest activity wins over the card update", async () => {
  const { escalationInputOf } = await import("./escalation");
  const input = escalationInputOf({ stage: "in_progress", dueAt: null, updatedAt: at(1) }, [
    { kind: "task_completed", createdAt: at(5) },
    { kind: "update_requested", createdAt: at(9) },
  ]);
  assert.deepEqual(input, { stage: "in_progress", dueAt: null, lastActivityAt: at(5), requests: [at(9)] });
});
