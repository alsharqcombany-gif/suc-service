import assert from "node:assert/strict";
import test from "node:test";
import { findShiftChoice, limitedByActiveTask, ownHours, parseShift, parseShiftNames, pickedChoice, shiftChoices, shiftHours, shiftOption, shiftSummary } from "./model";

test("a shift needs at least one valid day and real hours", () => {
  const base = { days: [4, 0, 0], starts: "08:00", ends: "16:00" };
  assert.deepEqual(parseShift(base), { ok: true, value: { days: [0, 4], starts: "08:00", ends: "16:00", secondStarts: null, secondEnds: null, dayHours: {} } });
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

test("a work day may have hours of its own", () => {
  const base = { days: [0, 5, 6], starts: "09:00", ends: "12:00", secondStarts: "17:00", secondEnds: "23:00" };
  const friday = { starts: "14:00", ends: "23:00", secondStarts: null, secondEnds: null };
  const parsed = parseShift({ ...base, dayHours: { 5: { starts: "14:00", ends: "23:00" }, 6: null } });
  assert.deepEqual(parsed, { ok: true, value: { ...base, dayHours: { 5: friday } } });
  assert.deepEqual(parseShift({ ...base, days: [0], dayHours: { 5: friday } }), { ok: true, value: { ...base, days: [0], dayHours: {} } }, "hours of a day off are left out");
  for (const bad of [{}, { ...friday, ends: "14:00" }, { ...friday, secondStarts: "20:00" }, "14:00"]) assert.deepEqual(parseShift({ ...base, dayHours: { 5: bad } }), { ok: false, error: "invalidHours" });
});

test("special days show after the usual hours, together when their hours are the same", () => {
  const usual = { starts: "09:00", ends: "17:00", secondStarts: null, secondEnds: null };
  const late = { ...usual, starts: "14:00", ends: "23:00" };
  const shift = { days: [0, 5, 6], ...usual, dayHours: { 5: late, 6: late } };
  assert.deepEqual(ownHours(shift), [{ days: [5, 6], periods: ["14:00–23:00"] }]);
  assert.deepEqual(ownHours({ ...shift, dayHours: { 5: late, 6: usual } }), [{ days: [5], periods: ["14:00–23:00"] }, { days: [6], periods: ["09:00–17:00"] }]);
  assert.equal(shiftSummary(shift, "en"), "\u206609:00–17:00\u2069 | Friday · Saturday: \u206614:00–23:00\u2069");
  assert.equal(shiftSummary({ ...shift, dayHours: {} }, "en"), "\u206609:00–17:00\u2069");
});

test("two periods on a special day are a choice of one, the same on every such day", () => {
  const names = { ar: "الصباح", en: "Morning", hi: "सुबह", ur: "صبح" };
  const usual = { starts: "09:00", ends: "12:00", secondStarts: "17:00", secondEnds: "23:00" };
  const saturday = { starts: "10:00", ends: "13:00", secondStarts: null, secondEnds: null };
  const split = { id: "a", names, schedule: { days: [0, 5, 6], ...usual, dayHours: { 5: usual, 6: usual } } };
  const plain = { id: "b", names, schedule: { days: [0, 5], ...usual, dayHours: {} } };
  assert.deepEqual(ownHours(split.schedule), [{ days: [5, 6], periods: ["09:00–12:00", "17:00–23:00"] }]);
  assert.deepEqual(shiftChoices(split).map((choice) => shiftOption(choice, "en", (text) => text)), [
    { id: "a:1", label: "Morning · \u206609:00–12:00 · 17:00–23:00\u2069 | Friday · Saturday: \u206609:00–12:00\u2069", chosen: "Friday · Saturday: \u206609:00–12:00\u2069" },
    { id: "a:2", label: "Morning · \u206609:00–12:00 · 17:00–23:00\u2069 | Friday · Saturday: \u206617:00–23:00\u2069", chosen: "Friday · Saturday: \u206617:00–23:00\u2069" },
  ]);
  const mixed = { ...split, schedule: { ...split.schedule, dayHours: { 5: usual, 6: saturday } } };
  assert.deepEqual(shiftChoices(mixed)[1].schedule.dayHours, { 5: { starts: "17:00", ends: "23:00", secondStarts: null, secondEnds: null }, 6: saturday }, "a special day with one period keeps it");
  assert.deepEqual(shiftChoices(plain).map(({ id, period }) => ({ id, period })), [{ id: "b", period: null }], "the usual second period is worked by everybody");

  assert.equal(findShiftChoice([split, plain], "a:2")?.period, 2);
  assert.equal(findShiftChoice([split, plain], "b")?.shift, plain);
  for (const bad of ["a", "a:3", "b:1", "c", "", null, 1]) assert.equal(findShiftChoice([split, plain], bad), undefined);

  assert.equal(pickedChoice({ shift: split, period: 1 })?.id, "a:1");
  assert.equal(pickedChoice({ shift: split, period: null }), null, "still to choose");
  assert.equal(pickedChoice({ shift: plain, period: 2 })?.id, "b", "a period kept from another time is ignored");
});

test("only Workers and Drivers are limited by an active task", () => {
  assert.deepEqual(["worker", "driver", "carwash", "supervisor", "admin", "followup", "developer", null].filter(limitedByActiveTask), ["worker", "driver"]);
});
