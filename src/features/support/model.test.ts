import { test } from "node:test";
import assert from "node:assert/strict";
import {
  availableStatuses,
  canAssign,
  canChangeStatus,
  canReply,
  canViewTicket,
  isUnread,
  matchesTicketFilter,
  matchesTicketSearch,
  parseDescription,
  parseReply,
  parseSubject,
  statusAfterReply,
  SUPPORT_STATUSES,
  type SupportStatus,
} from "./model";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const DEV = "44444444-4444-4444-8444-444444444444";

const owner = { id: OWNER, manage: false };
const other = { id: OTHER, manage: false };
const admin = { id: ADMIN, manage: true };
const ticket = (status: SupportStatus) => ({ createdBy: OWNER, status });

test("only the requester and the support desk can see a ticket", () => {
  assert.equal(canViewTicket(owner, ticket("open")), true);
  assert.equal(canViewTicket(admin, ticket("open")), true);
  assert.equal(canViewTicket(other, ticket("open")), false);
  for (const status of SUPPORT_STATUSES) {
    assert.equal(canReply(other, ticket(status)), false, status);
    assert.equal(availableStatuses(other, ticket(status)).length, 0, status);
  }
});

test("nobody replies to a closed ticket; everyone involved replies otherwise", () => {
  for (const status of SUPPORT_STATUSES) {
    assert.equal(canReply(owner, ticket(status)), status !== "closed", `owner ${status}`);
    assert.equal(canReply(admin, ticket(status)), status !== "closed", `admin ${status}`);
  }
});

test("the support desk may move a ticket to any other status", () => {
  for (const from of SUPPORT_STATUSES) {
    assert.deepEqual(availableStatuses(admin, ticket(from)), SUPPORT_STATUSES.filter((status) => status !== from));
  }
});

test("the requester may only reopen a resolved ticket or close their own", () => {
  assert.deepEqual(availableStatuses(owner, ticket("open")), ["closed"]);
  assert.deepEqual(availableStatuses(owner, ticket("in_progress")), ["closed"]);
  assert.deepEqual(availableStatuses(owner, ticket("resolved")), ["open", "closed"]);
  assert.deepEqual(availableStatuses(owner, ticket("closed")), []);
  assert.equal(canChangeStatus(owner, ticket("open"), "resolved"), false);
  assert.equal(canChangeStatus(owner, ticket("open"), "in_progress"), false);
  assert.equal(canChangeStatus(owner, ticket("closed"), "open"), false);
});

test("only the support desk assigns tickets", () => {
  assert.equal(canAssign(admin), true);
  assert.equal(canAssign(owner), false);
});

test("replies move the status: support picks up open tickets, requesters reopen resolved ones", () => {
  assert.equal(statusAfterReply(admin, ticket("open")), "in_progress");
  assert.equal(statusAfterReply(admin, ticket("in_progress")), "in_progress");
  assert.equal(statusAfterReply(admin, ticket("resolved")), "resolved");
  assert.equal(statusAfterReply(owner, ticket("resolved")), "open");
  assert.equal(statusAfterReply(owner, ticket("open")), "open");
  assert.equal(statusAfterReply(owner, ticket("in_progress")), "in_progress");
  // An Admin replying on their own ticket is the requester.
  const adminOwn = { createdBy: ADMIN, status: "resolved" as const };
  assert.equal(statusAfterReply(admin, adminOwn), "open");
  assert.equal(statusAfterReply(admin, { createdBy: ADMIN, status: "open" }), "open");
});

test("unread: someone else's activity after the reader's last visit, on tickets that concern the reader", () => {
  const base = { createdBy: OWNER, assignedTo: null as string | null, activityAt: "2026-12-06T10:00:00.000Z", activityBy: ADMIN };
  assert.equal(isUnread(owner, base, null), true);
  assert.equal(isUnread(owner, base, "2026-12-06T09:00:00.000Z"), true);
  assert.equal(isUnread(owner, base, "2026-12-06T10:00:00.000Z"), false);
  assert.equal(isUnread(owner, { ...base, activityBy: OWNER }, null), false);
  // Not the reader's ticket and not support: never unread.
  assert.equal(isUnread(other, base, null), false);
  // Support: unassigned or assigned to them.
  const fromOwner = { ...base, activityBy: OWNER };
  assert.equal(isUnread(admin, fromOwner, null), true);
  assert.equal(isUnread(admin, { ...fromOwner, assignedTo: ADMIN }, null), true);
  assert.equal(isUnread(admin, { ...fromOwner, assignedTo: DEV }, null), false);
});

test("validates subject, description, and replies", () => {
  assert.equal(parseSubject("  Login   fails\n on phone "), "Login fails on phone");
  assert.equal(parseSubject("a"), null);
  assert.equal(parseSubject("x".repeat(201)), null);
  assert.equal(parseSubject(42), null);
  assert.equal(parseDescription("  Steps:\r\n1. open\n2. tap  "), "Steps:\n1. open\n2. tap");
  assert.equal(parseDescription(" "), null);
  assert.equal(parseDescription("x".repeat(4001)), null);
  assert.equal(parseReply("ok"), "ok");
  assert.equal(parseReply("   "), null);
  assert.equal(parseReply(null), null);
});

test("search and filters", () => {
  const summary = { subject: "Printer offline", number: 12, createdByName: "Sara", status: "in_progress" as const, assignedTo: ADMIN };
  assert.equal(matchesTicketSearch(summary, "#12"), true);
  assert.equal(matchesTicketSearch(summary, "printer"), true);
  assert.equal(matchesTicketSearch(summary, "sara"), true);
  assert.equal(matchesTicketSearch(summary, "scanner"), false);
  assert.equal(matchesTicketFilter(summary, "active", ADMIN), true);
  assert.equal(matchesTicketFilter(summary, "mine", ADMIN), true);
  assert.equal(matchesTicketFilter(summary, "mine", DEV), false);
  assert.equal(matchesTicketFilter(summary, "unassigned", ADMIN), false);
  assert.equal(matchesTicketFilter({ ...summary, status: "resolved" }, "finished", ADMIN), true);
  assert.equal(matchesTicketFilter({ ...summary, assignedTo: null, status: "closed" }, "unassigned", ADMIN), false);
});
