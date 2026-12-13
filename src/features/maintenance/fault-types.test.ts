import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { daysForNewCard, dueAfterDays, dueDateKey, faultTypeLabel, faultTypeOptions, isFaultTypeKey, parseFaultDays, parseFaultTypeNames } from "./fault-types";

const BUILTIN = { periodic: "صيانة دورية", damage: "أعطال وأضرار", accident: "حوادث" };
const CUSTOM = `custom_${"a".repeat(32)}`;
const NAMES = { ar: "كهرباء", en: "Electrical", hi: "बिजली", ur: "بجلی" };

describe("fault categories", () => {
  it("accepts built-in and added keys only", () => {
    assert.ok(isFaultTypeKey("damage"));
    assert.ok(isFaultTypeKey(CUSTOM));
    assert.ok(!isFaultTypeKey("custom_123"));
    assert.ok(!isFaultTypeKey("other"));
  });

  it("validates days: 1–365, minimum ≤ default ≤ maximum", () => {
    assert.deepEqual(parseFaultDays({ minDays: "3", maxDays: "10", defaultDays: "5", supervisorChooses: true }), { ok: true, value: { minDays: 3, maxDays: 10, defaultDays: 5, supervisorChooses: true } });
    assert.equal(parseFaultDays({ minDays: "0", maxDays: "10", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "5", maxDays: "3", defaultDays: "4" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "3", maxDays: "10", defaultDays: "11" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "1", maxDays: "366", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "1.5", maxDays: "10", defaultDays: "5" }).ok, false);
  });

  it("uses the Supervisor's days only when allowed and within the range", () => {
    const range = { minDays: 3, maxDays: 10, defaultDays: 5 };
    assert.equal(daysForNewCard({ ...range, supervisorChooses: false }, "9"), 5);
    assert.equal(daysForNewCard({ ...range, supervisorChooses: true }, "9"), 9);
    assert.equal(daysForNewCard({ ...range, supervisorChooses: true }, ""), 5);
    assert.equal(daysForNewCard({ ...range, supervisorChooses: true }, "11"), null);
    assert.equal(daysForNewCard({ ...range, supervisorChooses: true }, "2"), null);
  });

  it("sets the due date to 23:59 Riyadh, days after the Riyadh opening day", () => {
    // 2026-12-13 22:30 Riyadh = 19:30 UTC; +3 days → 2026-12-16 23:59 Riyadh = 20:59 UTC.
    const now = Date.parse("2026-12-13T19:30:00Z");
    assert.equal(dueDateKey(now, 3), "2026-12-16");
    assert.equal(dueAfterDays(now, 3), "2026-12-16T20:59:00.000Z");
    // 01:00 Riyadh on the 14th is still the 14th there.
    assert.equal(dueDateKey(Date.parse("2026-12-13T22:00:00Z"), 1), "2026-12-15");
  });

  it("names added categories in the reader's language and lists them after the built-in ones", () => {
    assert.equal(faultTypeLabel("accident", null, "ar", BUILTIN), "حوادث");
    assert.equal(faultTypeLabel(CUSTOM, NAMES, "en", BUILTIN), "Electrical");
    const options = faultTypeOptions([{ faultType: CUSTOM, faultTypeNames: NAMES }, { faultType: "damage", faultTypeNames: null }, { faultType: null, faultTypeNames: null }], "ar", BUILTIN);
    assert.deepEqual(options.map((option) => option.value), ["periodic", "damage", "accident", CUSTOM]);
  });

  it("requires a 2–60 character name in each language", () => {
    assert.equal(parseFaultTypeNames(NAMES).ok, true);
    assert.equal(parseFaultTypeNames({ ...NAMES, hi: " " }).ok, false);
  });
});
