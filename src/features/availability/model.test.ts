import assert from "node:assert/strict";
import test from "node:test";
import { limitedByActiveTask, parseShift, parseShiftNames, shiftHours } from "./model";

test("a shift needs at least one valid day and real hours", () => {
  const base = { days: [4, 0, 0], starts: "08:00", ends: "16:00" };
  assert.deepEqual(parseShift(base), { ok: true, value: { days: [0, 4], starts: "08:00", ends: "16:00", secondStarts: null, secondEnds: null } });
  for (const days of [[], [7], [-1], [1.5], ["1"], "1", undefined]) assert.deepEqual(parseShift({ ...base, days }), { ok: false, error: "invalidDays" });
  for (const hours of [{ starts: "8:00" }, { ends: "24:00" }, { ends: "08:00" }, { starts: "" }, { starts: null }]) assert.deepEqual(parseShift({ ...base, ...hours }), { ok: false, error: "invalidHours" });
  assert.equal(parseShift({ ...base, starts: "22:00", ends: "06:00" }).ok, true, "a shift may end the next day");
});

test("a split shift has both times of its second period or neither", () => {
  const base = { days: [1], starts: "08:00", ends: "12:00" };
  assert.equal(parseShift({ ...base, secondStarts: "", secondEnds: "" }).ok, true);
  assert.equal(parseShift({ ...base, secondStarts: "16:00", secondEnds: "20:00" }).ok, true);
  assert.deepEqual(parseShift({ ...base, secondStarts: "16:00" }), { ok: false, error: "invalidHours" });
  assert.deepEqual(parseShift({ ...base, secondStarts: "16:00", secondEnds: "16:00" }), { ok: false, error: "invalidHours" });
});

test("a shift has a name in at least one language, used for the others until they are translated", () => {
  const names = { ar: " وردية  الصباح ", en: "Morning", hi: "सुबह", ur: "صبح" };
  assert.deepEqual(parseShiftNames(names), { ok: true, value: { ...names, ar: "وردية الصباح" } });
  assert.deepEqual(parseShiftNames({ en: "Night" }), { ok: true, value: { ar: "Night", en: "Night", hi: "Night", ur: "Night" } });
  for (const bad of [null, {}, { ar: " ", ur: 5 }, { ...names, en: "x".repeat(61) }]) assert.deepEqual(parseShiftNames(bad), { ok: false, error: "invalidNames" });
});

test("the hours of a shift show both periods", () => {
  const shift = { days: [0], starts: "08:00", ends: "12:00", secondStarts: null, secondEnds: null };
  assert.equal(shiftHours(shift), "08:00–12:00");
  assert.equal(shiftHours({ ...shift, secondStarts: "16:00", secondEnds: "20:00" }), "08:00–12:00 · 16:00–20:00");
});

test("only Workers and Drivers are limited by an active task", () => {
  assert.deepEqual(["worker", "driver", "carwash", "supervisor", "admin", "followup", "developer", null].filter(limitedByActiveTask), ["worker", "driver"]);
});
