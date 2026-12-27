import { test } from "node:test";
import assert from "node:assert/strict";
import { inventoryErrorFromDb, isLowStock, isOutOfStock, parseItemInput, parseMovementInput, stockValue } from "./model";

const ITEM = "0b0f8f3a-8a51-4f0e-9a3b-6f8e2f1d2c3b";
const REQUEST = "5e3c1a2b-1111-4222-8333-944455556666";

test("item input", () => {
  assert.deepEqual(parseItemInput({ name: " فلتر زيت ", partNumber: "", unit: "piece", unitCost: "٢٥", minQuantity: "2" }),
    { ok: true, value: { name: "فلتر زيت", partNumber: null, unit: "piece", unitCost: "25.00", minQuantity: "2.00" } });
  assert.deepEqual(parseItemInput({ name: "x", unit: "piece" }), { ok: false, error: "invalidName" });
  assert.deepEqual(parseItemInput({ name: "زيت", unit: "barrel" }), { ok: false, error: "invalidUnit" });
  assert.deepEqual(parseItemInput({ name: "زيت", unit: "liter", unitCost: "-1" }), { ok: false, error: "invalidCost" });
});

test("movement input: positive quantity; cost only in; card only out", () => {
  const into = parseMovementInput({ requestId: REQUEST, itemId: ITEM, kind: "in", quantity: "3", unitCost: "10", cardId: ITEM });
  assert.ok(into.ok && into.value.unitCost === "10.00" && into.value.cardId === null);
  const out = parseMovementInput({ requestId: REQUEST, itemId: ITEM, kind: "out", quantity: "1.5", unitCost: "10", cardId: ITEM, note: "تركيب" });
  assert.ok(out.ok && out.value.unitCost === null && out.value.cardId === ITEM && out.value.quantity === "1.50");
  assert.deepEqual(parseMovementInput({ requestId: REQUEST, itemId: ITEM, kind: "out", quantity: "0" }), { ok: false, error: "invalidQuantity" });
  assert.deepEqual(parseMovementInput({ requestId: REQUEST, itemId: ITEM, kind: "out", quantity: "1", cardId: "x" }), { ok: false, error: "invalidCard" });
});

test("low stock, stock value, database errors", () => {
  assert.equal(isLowStock({ quantity: 2, minQuantity: 2 }), true);
  assert.equal(isLowStock({ quantity: 2, minQuantity: null }), false);
  assert.equal(isOutOfStock({ quantity: 0 }), true);
  assert.equal(isOutOfStock({ quantity: 1 }), false);
  assert.equal(stockValue([{ quantity: 3, unitCost: 10.5 }, { quantity: 1, unitCost: null }]), 31.5);
  assert.equal(inventoryErrorFromDb("suc:insufficient_stock"), "insufficientStock");
  assert.equal(inventoryErrorFromDb("other"), null);
});
