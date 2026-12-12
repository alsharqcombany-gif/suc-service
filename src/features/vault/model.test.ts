import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canReverse,
  monthBounds,
  parseAmount,
  parseCardNumber,
  parseDate,
  parseMonthFilter,
  parseReversalInput,
  parseVaultInput,
  riyadhToday,
  signedAmount,
  vaultErrorFromDb,
} from "./model";

const REQUEST = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
// 2026-12-12 10:00 Riyadh (07:00 UTC).
const NOW = Date.parse("2026-12-12T07:00:00Z");

test("parseAmount accepts positive amounts with up to two decimals, as exact strings", () => {
  assert.equal(parseAmount("1500"), "1500.00");
  assert.equal(parseAmount("0.5"), "0.50");
  assert.equal(parseAmount(" 0012.34 "), "12.34");
  assert.equal(parseAmount("١٢٣٫٤٥"), "123.45");
  assert.equal(parseAmount("100000000"), "100000000.00");
  assert.equal(parseAmount(250), "250.00");
  for (const bad of ["", "0", "0.00", "-5", "1.234", "1,500", "1e3", "abc", "100000000.01", null, undefined]) {
    assert.equal(parseAmount(bad), null, String(bad));
  }
});

test("parseDate refuses invalid and future dates (Riyadh calendar)", () => {
  assert.deepEqual(parseDate("2026-12-12", NOW), { ok: true, value: "2026-12-12" });
  assert.deepEqual(parseDate("2026-12-13", NOW), { ok: false, error: "futureDate" });
  assert.deepEqual(parseDate("2026-02-30", NOW), { ok: false, error: "invalidDate" });
  assert.deepEqual(parseDate("1999-12-31", NOW), { ok: false, error: "invalidDate" });
  assert.deepEqual(parseDate("12/12/2026", NOW), { ok: false, error: "invalidDate" });
  // 22:30 UTC on the 12th is already the 13th in Riyadh.
  assert.equal(riyadhToday(Date.parse("2026-12-12T22:30:00Z")), "2026-12-13");
});

test("parseCardNumber reads MC codes and bare numbers", () => {
  assert.equal(parseCardNumber(""), null);
  assert.equal(parseCardNumber("MC-1001"), 1001);
  assert.equal(parseCardNumber("mc 1002"), 1002);
  assert.equal(parseCardNumber("1003"), 1003);
  assert.equal(parseCardNumber("TR-1001"), "invalid");
  assert.equal(parseCardNumber("MC-0"), "invalid");
});

test("parseVaultInput validates each kind and ignores fields that do not apply", () => {
  const base = { requestId: REQUEST, amount: "250", occurredOn: "2026-12-10", source: "  Finance   transfer ", purpose: "Opening balance" };
  const deposit = parseVaultInput({ ...base, kind: "deposit", recipientType: "user", recipientId: PERSON, cardNumber: "MC-1001" }, NOW);
  assert.deepEqual(deposit, { ok: true, value: { requestId: REQUEST, kind: "deposit", amount: "250.00", occurredOn: "2026-12-10", source: "Finance transfer", purpose: "Opening balance", reference: null, recipient: null, cardNumber: null } });

  const expense = parseVaultInput({ ...base, kind: "expense", cardNumber: "MC-1001", reference: " INV-9 " }, NOW);
  assert.equal(expense.ok && expense.value.cardNumber, 1001);
  assert.equal(expense.ok && expense.value.reference, "INV-9");

  const allocation = parseVaultInput({ ...base, kind: "allocation", recipientType: "user", recipientId: PERSON.toUpperCase() }, NOW);
  assert.deepEqual(allocation.ok && allocation.value.recipient, { type: "user", id: PERSON });

  assert.deepEqual(parseVaultInput({ ...base, kind: "allocation" }, NOW), { ok: false, error: "invalidRecipient" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "allocation", recipientType: "team", recipientId: PERSON }, NOW), { ok: false, error: "invalidRecipient" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "reversal" }, NOW), { ok: false, error: "invalidKind" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", requestId: "x" }, NOW), { ok: false, error: "failed" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", amount: "0" }, NOW), { ok: false, error: "invalidAmount" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", occurredOn: "2027-01-01" }, NOW), { ok: false, error: "futureDate" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", source: "x" }, NOW), { ok: false, error: "invalidSource" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", purpose: " " }, NOW), { ok: false, error: "invalidPurpose" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "deposit", reference: "r".repeat(101) }, NOW), { ok: false, error: "invalidReference" });
  assert.deepEqual(parseVaultInput({ ...base, kind: "expense", cardNumber: "card" }, NOW), { ok: false, error: "invalidCard" });
});

test("parseReversalInput requires the transaction and a reason", () => {
  assert.deepEqual(parseReversalInput({ requestId: REQUEST, transactionId: PERSON, reason: " Entered twice " }), { ok: true, value: { requestId: REQUEST, transactionId: PERSON, reason: "Entered twice" } });
  assert.deepEqual(parseReversalInput({ requestId: REQUEST, transactionId: "nope", reason: "Entered twice" }), { ok: false, error: "notFound" });
  assert.deepEqual(parseReversalInput({ requestId: REQUEST, transactionId: PERSON, reason: "" }), { ok: false, error: "invalidPurpose" });
});

test("database errors map to Vault errors", () => {
  assert.equal(vaultErrorFromDb("suc:insufficient_balance"), "insufficientBalance");
  assert.equal(vaultErrorFromDb("ERROR: suc:already_reversed"), "alreadyReversed");
  assert.equal(vaultErrorFromDb("suc:card_not_found"), "cardNotFound");
  assert.equal(vaultErrorFromDb("suc:append_only"), null);
  assert.equal(vaultErrorFromDb(undefined), null);
});

test("reversal rules, signs and filters", () => {
  assert.equal(canReverse({ kind: "deposit", reversedByNumber: null }), true);
  assert.equal(canReverse({ kind: "deposit", reversedByNumber: 1004 }), false);
  assert.equal(canReverse({ kind: "reversal", reversedByNumber: null }), false);
  assert.equal(signedAmount({ direction: "in", amount: 10 }), 10);
  assert.equal(signedAmount({ direction: "out", amount: 10 }), -10);
  assert.equal(parseMonthFilter("2026-12", NOW), "2026-12");
  assert.equal(parseMonthFilter("2027-01", NOW), null);
  assert.equal(parseMonthFilter("2026-13", NOW), null);
  assert.deepEqual(monthBounds("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(monthBounds("2028-02"), { from: "2028-02-01", to: "2028-02-29" });
});
