import assert from "node:assert/strict";
import { test } from "node:test";
import { newRecoveryCode, newRecoveryTicket, parseRecoveryCode, RECOVERY_TICKET_SECONDS, recoveryCodeHash, recoveryCookieOptions, recoveryRequests, recoveryRequestsCookie, recoveryTicketHash } from "./recovery";

test("a new code is eight digits and differs from the last", () => {
  const codes = new Set(Array.from({ length: 200 }, newRecoveryCode));
  for (const code of codes) assert.match(code, /^[0-9]{8}$/);
  assert.ok(codes.size > 190);
});

test("a code is read as typed: spaces, dashes and other digits", () => {
  for (const typed of ["12345678", " 1234 5678 ", "1234-5678", "١٢٣٤ ٥٦٧٨", "۱۲۳۴۵۶۷۸", "१२३४५६७८", "\u200e1234 5678\u200f"]) assert.equal(parseRecoveryCode(typed), "12345678", typed);
  for (const typed of ["", "1234567", "123456789", "1234567a", "12345678".repeat(6)]) assert.equal(parseRecoveryCode(typed), null, typed);
});

test("the stored hash is bound to the account and the server's secret", () => {
  const hash = recoveryCodeHash("secret-a", "Person@Example.com ", "12345678");
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, recoveryCodeHash("secret-a", "person@example.com", "12345678"));
  assert.notEqual(hash, recoveryCodeHash("secret-a", "other@example.com", "12345678"));
  assert.notEqual(hash, recoveryCodeHash("secret-b", "person@example.com", "12345678"));
  assert.throws(() => recoveryCodeHash("", "person@example.com", "12345678"));
});

test("a ticket is random and only well-formed ones are hashed", () => {
  const ticket = newRecoveryTicket();
  assert.match(recoveryTicketHash(ticket) ?? "", /^[0-9a-f]{64}$/);
  for (const bad of [null, undefined, "", "short", `${ticket}=`, "'; drop table x; --"]) assert.equal(recoveryTicketHash(bad), null);
});

test("the ticket cookie cannot be read by scripts or sent from other sites", () => {
  assert.deepEqual(recoveryCookieOptions(true), { httpOnly: true, sameSite: "strict", secure: true, path: "/", maxAge: RECOVERY_TICKET_SECONDS });
  assert.equal(recoveryCookieOptions(true, 60).maxAge, 60);
});

test("three requests from a device, then ten minutes from the last one", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const after = (count: number, seconds: number) => recoveryRequests(recoveryRequestsCookie(count, now), now + seconds * 1000);
  assert.deepEqual(recoveryRequests(undefined, now), { count: 0, wait: 0 });
  assert.deepEqual(after(1, 5), { count: 1, wait: 0 });
  assert.deepEqual(after(2, 599), { count: 2, wait: 0 });
  assert.deepEqual(after(3, 0), { count: 3, wait: 600 });
  assert.deepEqual(after(3, 599), { count: 3, wait: 1 });
  assert.deepEqual(after(3, 600), { count: 0, wait: 0 });
  for (const bad of ["", "3", "3.x", "0.1798372800", "-1.1798372800", "3.9999999999"]) assert.deepEqual(recoveryRequests(bad, now), { count: 0, wait: 0 }, bad);
});
