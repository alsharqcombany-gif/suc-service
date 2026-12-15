import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isCarWashId, parseCarWashForm, searchCarWashes, type CarWash } from "./model";

describe("parseCarWashForm", () => {
  it("accepts a complete form and normalizes spaces", () => {
    const result = parseCarWashForm({ name: "  مغسلة   النخبة ", address: "حي الروضة،  شارع الأمير", contactName: "سالم", contactPhone: "+966 55 123 4567", notes: "يغسل السيارات الكبيرة\r\nمساءً" });
    assert.deepEqual(result, { ok: true, value: { name: "مغسلة النخبة", address: "حي الروضة، شارع الأمير", contactName: "سالم", contactPhone: "+966 55 123 4567", notes: "يغسل السيارات الكبيرة\nمساءً" } });
  });
  it("keeps optional fields empty as null", () => {
    assert.deepEqual(parseCarWashForm({ name: "مغسلة الندى" }), { ok: true, value: { name: "مغسلة الندى", address: null, contactName: null, contactPhone: null, notes: null } });
  });
  it("rejects a missing, short or long name", () => {
    for (const name of [undefined, "", " ", "م", "م".repeat(151)]) assert.deepEqual(parseCarWashForm({ name }), { ok: false, error: "name" });
  });
  it("rejects a malformed phone and over-long fields", () => {
    assert.deepEqual(parseCarWashForm({ name: "مغسلة", contactPhone: "abc" }), { ok: false, error: "phone" });
    assert.deepEqual(parseCarWashForm({ name: "مغسلة", address: "x".repeat(201) }), { ok: false, error: "invalid" });
    assert.deepEqual(parseCarWashForm({ name: "مغسلة", notes: "x".repeat(2001) }), { ok: false, error: "invalid" });
  });
  it("ignores branch and creator sent by the client", () => {
    const result = parseCarWashForm({ name: "مغسلة", branchId: "11111111-1111-1111-1111-111111111111", createdBy: "x" });
    assert.ok(result.ok);
    assert.equal("branchId" in result.value, false);
    assert.equal("createdBy" in result.value, false);
  });
});

describe("searchCarWashes", () => {
  const base = { address: null, contactName: null, contactPhone: null, notes: null, createdBy: "u", createdByName: "سالم", createdAt: "", updatedAt: "", mine: false } as const;
  const list: CarWash[] = [
    { ...base, id: "1", name: "مغسلة الندى", status: "inactive" },
    { ...base, id: "2", name: "مغسلة البحر", status: "active", address: "طريق الملك فهد" },
    { ...base, id: "3", name: "مغسلة النخبة", status: "active" },
  ];
  it("lists active ones first", () => {
    assert.deepEqual(searchCarWashes(list, "", "").map((item) => item.id), ["2", "3", "1"]);
  });
  it("filters by status and text", () => {
    assert.deepEqual(searchCarWashes(list, "", "inactive").map((item) => item.id), ["1"]);
    assert.deepEqual(searchCarWashes(list, "الملك", "").map((item) => item.id), ["2"]);
  });
});

it("isCarWashId accepts UUIDs only", () => {
  assert.equal(isCarWashId("7f1d0d43-011b-4b37-a00f-f5f48cff1ece"), true);
  assert.equal(isCarWashId("1 OR 1=1"), false);
});
