import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeViewAs, encodeViewAs, isBannedUntil, isViewReferer, stripViewPrefix, viewAsActive, withViewPrefix, type ViewAsTicket } from "./model";

const NOW = Date.parse("2026-12-12T09:00:00Z");
const ADMIN = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const ticket: ViewAsTicket = { actorId: ADMIN, targetId: WORKER, role: "worker", expiresAt: NOW + 60_000 };

test("cookie: round-trips a valid view", () => {
  assert.deepEqual(decodeViewAs(encodeViewAs(ticket), NOW), ticket);
});

test("cookie: rejects expired, malformed, self, and non-viewable roles", () => {
  assert.equal(decodeViewAs(undefined, NOW), null);
  assert.equal(decodeViewAs(encodeViewAs({ ...ticket, expiresAt: NOW }), NOW), null);
  assert.equal(decodeViewAs(encodeViewAs({ ...ticket, targetId: ADMIN }), NOW), null);
  assert.equal(decodeViewAs(`v1.${ADMIN}.${WORKER}.admin.${NOW + 1000}`, NOW), null);
  assert.equal(decodeViewAs(`v1.${ADMIN}.${WORKER}.developer.${NOW + 1000}`, NOW), null);
  assert.equal(decodeViewAs(`v1.${ADMIN}.not-a-uuid.worker.${NOW + 1000}`, NOW), null);
  assert.equal(decodeViewAs(`v2.${ADMIN}.${WORKER}.worker.${NOW + 1000}`, NOW), null);
  assert.equal(decodeViewAs(`${encodeViewAs(ticket)}.extra`, NOW), null);
});

test("active: only for the cookie's own actor holding accounts:view-as", () => {
  assert.equal(viewAsActive(ADMIN, "admin", ticket), true);
  assert.equal(viewAsActive(ADMIN, "developer", ticket), true);
  // Another account's cookie, a role without the permission, or no cookie.
  assert.equal(viewAsActive(WORKER, "admin", ticket), false);
  assert.equal(viewAsActive(ADMIN, "followup", ticket), false);
  assert.equal(viewAsActive(ADMIN, "admin", null), false);
  assert.equal(viewAsActive(null, null, ticket), false);
});

test("view tab: prefix and Referer", () => {
  assert.equal(stripViewPrefix("/view"), "/");
  assert.equal(stripViewPrefix("/view/"), "/");
  assert.equal(stripViewPrefix("/view/trips"), "/trips");
  assert.equal(stripViewPrefix("/viewer"), null);
  assert.equal(stripViewPrefix("/trips"), null);
  assert.equal(withViewPrefix("/"), "/view");
  assert.equal(withViewPrefix("/trips"), "/view/trips");
  assert.equal(isViewReferer("http://localhost:3000/view/trips", "localhost:3000"), true);
  assert.equal(isViewReferer("http://localhost:3000/trips", "localhost:3000"), false);
  // Another site's page under /view is not the view tab.
  assert.equal(isViewReferer("https://example.com/view/", "localhost:3000"), false);
  assert.equal(isViewReferer(null, "localhost:3000"), false);
  assert.equal(isViewReferer("not a url", "localhost:3000"), false);
});

test("banned: only while banned_until lies in the future", () => {
  assert.equal(isBannedUntil(new Date(NOW + 1000).toISOString(), NOW), true);
  assert.equal(isBannedUntil(new Date(NOW - 1000).toISOString(), NOW), false);
  assert.equal(isBannedUntil(null, NOW), false);
});
