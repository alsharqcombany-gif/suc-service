import assert from "node:assert/strict";
import { test } from "node:test";
import { newRecoveryCode, newRecoveryTicket, parseRecoveryCode, RECOVERY_TICKET_SECONDS, recoveryCodeHash, recoveryCookieOptions, recoveryNumber, recoveryNumberHash, recoveryTicketHash } from "./recovery";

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

test("the number the Admin asks for comes from the device's ticket, and cannot be worked out without the server's secret", () => {
  const ticket = newRecoveryTicket();
  const number = recoveryNumber("secret-a", ticket);
  assert.match(number, /^[0-9]{4}$/);
  assert.equal(number, recoveryNumber("secret-a", ticket));
  assert.ok(new Set(Array.from({ length: 200 }, () => recoveryNumber("secret-a", newRecoveryTicket()))).size > 150);
  assert.throws(() => recoveryNumber("", ticket));
  const hash = recoveryNumberHash("secret-a", "Person@Example.com ", number);
  assert.equal(hash, recoveryNumberHash("secret-a", "person@example.com", number));
  assert.notEqual(hash, recoveryNumberHash("secret-a", "other@example.com", number));
  assert.notEqual(hash, recoveryCodeHash("secret-a", "person@example.com", number));
  for (const typed of [number, ` ${number} `, number.replace(/\d/g, (digit) => String.fromCharCode(0x660 + Number(digit)))]) assert.equal(parseRecoveryCode(typed, 4), number);
  for (const typed of ["", "123", "12345", "12a4"]) assert.equal(parseRecoveryCode(typed, 4), null, typed);
});

test("a ticket is random and only well-formed ones are hashed", () => {
  const ticket = newRecoveryTicket();
  assert.match(recoveryTicketHash(ticket) ?? "", /^[0-9a-f]{64}$/);
  for (const bad of [null, undefined, "", "short", `${ticket}=`, "'; drop table x; --"]) assert.equal(recoveryTicketHash(bad), null);
});

test("the ticket cookie cannot be read by scripts or sent from other sites", () => {
  assert.deepEqual(recoveryCookieOptions(true), { httpOnly: true, sameSite: "strict", secure: true, path: "/", maxAge: RECOVERY_TICKET_SECONDS });
});
