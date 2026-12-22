import { test } from "node:test";
import assert from "node:assert/strict";
import { entryCode, linkedEndings, needsInvoice, parseAmount, parseClassifyInput, parseLinkInput, parseManualInput, parseSpendDate } from "./model";

const NOW = Date.parse("2026-12-22T10:00:00+03:00");
const CARD = "0b0f8f3a-8a51-4f0e-9a3b-6f8e2f1d2c3b";
const REQUEST = "5e3c1a2b-1111-4222-8333-944455556666";

test("link input: bank name and 4-digit endings (card optional, Arabic-Indic accepted)", () => {
  assert.deepEqual(parseLinkInput({ bankName: " الراجحي ", accountLast4: "١٢٣٤", cardLast4: "" }), { ok: true, value: { bankName: "الراجحي", accountLast4: "1234", cardLast4: null } });
  assert.deepEqual(parseLinkInput({ bankName: "SNB", accountLast4: "123" }), { ok: false, error: "invalidLast4" });
  assert.deepEqual(parseLinkInput({ bankName: "SNB", accountLast4: "1234", cardLast4: "12a4" }), { ok: false, error: "invalidLast4" });
  assert.deepEqual(parseLinkInput({ bankName: "S", accountLast4: "1234" }), { ok: false, error: "invalidBank" });
  assert.deepEqual(linkedEndings({ accountLast4: "1234", cardLast4: "5678" }), ["1234", "5678"]);
});

test("classify: a card purpose needs the card; parts may go to the inventory", () => {
  assert.deepEqual(parseClassifyInput({ category: "maintenance_card", description: "تغيير زيت" }), { ok: false, error: "invalidCard" });
  const card = parseClassifyInput({ category: "maintenance_card", cardId: CARD, description: "تغيير زيت" });
  assert.ok(card.ok && card.value.cardId === CARD && card.value.parts === null);
  const parts = parseClassifyInput({ category: "spare_parts", description: "فلاتر", addToInventory: "1", partName: "فلتر زيت", partUnit: "piece", partQuantity: "4" });
  assert.ok(parts.ok && parts.value.parts?.newName === "فلتر زيت" && parts.value.parts.quantity === "4.00");
  assert.deepEqual(parseClassifyInput({ category: "spare_parts", description: "فلاتر", addToInventory: "1", partName: "فلتر", partQuantity: "0" }), { ok: false, error: "invalidQuantity" });
  assert.deepEqual(parseClassifyInput({ category: "fuel", description: "x" }), { ok: false, error: "invalidCategory" });
  const other = parseClassifyInput({ category: "other", cardId: CARD, description: "أدوات" });
  assert.ok(other.ok && other.value.cardId === null, "a card is kept only for the card purpose");
});

test("manual cash spending: amount, date not in the future", () => {
  const ok = parseManualInput({ requestId: REQUEST, amount: "150.5", occurredOn: "2026-12-20", category: "other", description: "أدوات" }, NOW);
  assert.ok(ok.ok && ok.value.amount === "150.50");
  assert.deepEqual(parseManualInput({ requestId: REQUEST, amount: "150", occurredOn: "2026-12-23", category: "other", description: "أدوات" }, NOW), { ok: false, error: "invalidDate" });
  assert.deepEqual(parseManualInput({ requestId: REQUEST, amount: "-5", occurredOn: "2026-12-20", category: "other", description: "أدوات" }, NOW), { ok: false, error: "invalidAmount" });
  assert.equal(parseSpendDate("2026-12-22", NOW), new Date(NOW).toISOString(), "today: the time of recording");
  assert.equal(parseAmount("٥٠"), "50.00");
});

test("needs invoice: spending without purpose or photo, never reversed or money in", () => {
  assert.equal(needsInvoice({ direction: "out", category: null, hasInvoice: false, reversed: null }), true);
  assert.equal(needsInvoice({ direction: "out", category: "other", hasInvoice: false, reversed: null }), true);
  assert.equal(needsInvoice({ direction: "out", category: "other", hasInvoice: true, reversed: null }), false);
  assert.equal(needsInvoice({ direction: "in", category: null, hasInvoice: false, reversed: null }), false);
  assert.equal(needsInvoice({ direction: "out", category: null, hasInvoice: false, reversed: { at: "", by: "", reason: "" } }), false);
  assert.equal(entryCode(1001), "SA-1001");
});
