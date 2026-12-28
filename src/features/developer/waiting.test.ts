import assert from "node:assert/strict";
import { test } from "node:test";
import type { SystemEvent } from "./events";
import { sortWaiting, waitingHref, waitingItem, waitingProblems } from "./waiting";

const event = (change: Partial<SystemEvent>): SystemEvent => ({
  id: 1, kind: "page_error", subject: "/trips", level: "critical", openedAt: "2026-12-28T10:00:00Z", lastSeenAt: "2026-12-28T10:00:00Z", noticedAt: "2026-12-28T10:00:00Z", resolvedAt: null, times: 1, details: {}, isNew: true, ...change,
});

test("only open problems that the health card does not show wait here", () => {
  const items = waitingProblems([
    event({ id: 1 }),
    event({ id: 2, kind: "check", subject: "backups" }),
    event({ id: 3, kind: "restarted", level: "info" }),
    event({ id: 4, resolvedAt: "2026-12-28T11:00:00Z" }),
    event({ id: 5, kind: "sign_in_blocked", level: "warning" }),
  ]);
  assert.deepEqual(items.map((item) => [item.id, item.problem, item.critical]), [["1", "page_error", true], ["5", "sign_in_blocked", false]]);
});

test("a severe problem comes first, then by kind, the longest wait first", () => {
  const at = (hour: number) => `2026-12-28T0${hour}:00:00Z`;
  const sorted = sortWaiting([
    waitingItem({ kind: "problem", id: "small", at: at(1) }),
    waitingItem({ kind: "registration", id: "account", at: at(1) }),
    waitingItem({ kind: "ticket", id: "newer", at: at(5) }),
    waitingItem({ kind: "ticket", id: "older", at: at(2) }),
    waitingItem({ kind: "recovery", id: "code", at: at(6) }),
    waitingItem({ kind: "problem", id: "severe", at: at(7), critical: true }),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["severe", "code", "older", "newer", "account", "small"]);
});

test("each item opens its own record", () => {
  assert.equal(waitingHref({ kind: "recovery", id: "a" }), "/users?recovery=a");
  assert.equal(waitingHref({ kind: "registration", id: "a" }), "/users?request=a");
  assert.equal(waitingHref({ kind: "ticket", id: "a" }), "/support?ticket=a");
  assert.equal(waitingHref({ kind: "problem", id: "7" }), "/notifications?event=7");
});
