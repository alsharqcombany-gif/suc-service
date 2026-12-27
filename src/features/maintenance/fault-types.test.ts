import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { daysForNewCard, dueAfterDays, dueDateKey, dueForDuration, durationForNewCard, faultTypeLabel, faultTypeOptions, isFaultTypeKey, parseFaultDays, parseFaultTypeNames } from "./fault-types";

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
    assert.deepEqual(parseFaultDays({ minDays: "3", maxDays: "10", defaultDays: "5", supervisorChooses: true }), { ok: true, value: { minDays: 3, minHours: null, maxDays: 10, defaultDays: 5, supervisorChooses: true } });
    assert.equal(parseFaultDays({ minDays: "0", maxDays: "10", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "5", maxDays: "3", defaultDays: "4" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "3", maxDays: "10", defaultDays: "11" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "1", maxDays: "366", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "1.5", maxDays: "10", defaultDays: "5" }).ok, false);
  });

  it("accepts a minimum in hours (1–8760), stored with its whole days rounded up", () => {
    assert.deepEqual(parseFaultDays({ minDays: "4", minUnit: "hours", maxDays: "5", defaultDays: "4", supervisorChooses: true }), { ok: true, value: { minDays: 1, minHours: 4, maxDays: 5, defaultDays: 4, supervisorChooses: true } });
    assert.deepEqual(parseFaultDays({ minDays: "49", minUnit: "hours", maxDays: "5", defaultDays: "3" }), { ok: true, value: { minDays: 3, minHours: 49, maxDays: 5, defaultDays: 3, supervisorChooses: false } });
    assert.equal(parseFaultDays({ minDays: "49", minUnit: "hours", maxDays: "5", defaultDays: "2" }).ok, false, "default below 49 hours");
    assert.equal(parseFaultDays({ minDays: "121", minUnit: "hours", maxDays: "5", defaultDays: "5" }).ok, false, "minimum above the maximum days");
    assert.equal(parseFaultDays({ minDays: "0", minUnit: "hours", maxDays: "5", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "8761", minUnit: "hours", maxDays: "365", defaultDays: "365" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "2", minUnit: "weeks", maxDays: "5", defaultDays: "5" }).ok, false);
    assert.equal(parseFaultDays({ minDays: "1000", maxDays: "5", defaultDays: "5" }).ok, false, "days keep three digits");
  });

  it("lets the Supervisor choose hours only when the minimum is in hours, within minimum hours … maximum days", () => {
    const hours = { minDays: 1, minHours: 4, maxDays: 2, defaultDays: 1, supervisorChooses: true };
    assert.deepEqual(durationForNewCard(hours, "6", "hours"), { unit: "hours", value: 6 });
    assert.deepEqual(durationForNewCard(hours, "48", "hours"), { unit: "hours", value: 48 });
    assert.equal(durationForNewCard(hours, "3", "hours"), null);
    assert.equal(durationForNewCard(hours, "49", "hours"), null);
    assert.deepEqual(durationForNewCard(hours, "2", "days"), { unit: "days", value: 2 });
    assert.deepEqual(durationForNewCard(hours, "", undefined), { unit: "days", value: 1 }, "empty → default days");
    assert.equal(durationForNewCard({ ...hours, minHours: null }, "6", "hours"), null, "no hours when the minimum is in days");
    assert.deepEqual(durationForNewCard({ ...hours, supervisorChooses: false }, "6", "hours"), { unit: "days", value: 1 }, "Admin's default when the Supervisor may not choose");
    assert.equal(durationForNewCard(hours, "2", "weeks"), null);
    const now = Date.parse("2026-12-13T19:30:00Z");
    assert.equal(dueForDuration(now, { unit: "hours", value: 6 }), "2026-12-14T01:30:00.000Z");
    assert.equal(dueForDuration(now, { unit: "days", value: 3 }), dueAfterDays(now, 3));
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

  it("requires a 2–60 character name in at least one language", () => {
    assert.equal(parseFaultTypeNames(NAMES).ok, true);
    assert.equal(parseFaultTypeNames({ ...NAMES, hi: " " }).ok, true, "translated automatically");
    assert.equal(parseFaultTypeNames({ ...NAMES, hi: "x" }).ok, false);
    assert.equal(parseFaultTypeNames({ hi: " " }).ok, false);
  });
});
