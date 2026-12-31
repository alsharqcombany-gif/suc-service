import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTO_CLOSE_TIMES, detectVoiceType, durationMinutes, isWashTaskType, finishedOnTime, MAX_PARTICIPANTS, CAR_WASH_NAME_MAX, MAX_CAR_WASH_NAMES, groupByDay, isHandover, MIN_PHOTOS, minPhotos, photoLimit, photoRuleText, parseDecision, parseFinishInput, finishReadingsAsked, readingsAsked, takeReadings, parseTaskEdit, parseReviewNote, parseReviewRating, parseStartInput,
  isFinished, isSubmitted, reviewCursor, sortForReview, sortWorkers, summarizeToday, taskTime, TASK_TYPES, taskTypeName, RECENT_VEHICLES, recentVehiclesFirst, takenPlates, usualTypesFirst, type WorkReport, closesInMs, timeLeftMs } from "./model";
import { plateKey } from "../vehicles/plate";
import { NO_HOLDS, summarizeHolds, type Hold } from "./holds";

// 2026-12-07 12:00 Saudi time.
const NOW = Date.parse("2026-12-07T09:00:00Z");
const VEHICLE = "0f8fad5b-d9cb-469f-a165-70867728950e";
const start = { taskType: "standard_wash", vehicleId: VEHICLE, title: "  غسيل   السيارة " };

function report(patch: Partial<WorkReport> & Pick<WorkReport, "id">): WorkReport {
  return {
    workerId: "w", title: patch.id, taskType: "standard_wash", taskTypeNames: null, minPhotos: { before: 5, after: 5 }, startedAt: "2026-12-07T06:00:00Z", durationMinutes: 10, allottedMinutes: null,
    completedAt: "2026-12-07T06:10:00Z", notes: null, vehicle: null, status: "pending", reviewNote: null, followupRating: null, followupStars: null, reviewedBy: null, reviewedAt: null,
    createdAt: "2026-12-07T06:00:00Z", beforePhotoUrls: [], afterPhotoUrls: [], participants: [], carWashParticipants: [], voiceUrl: null, notesVoiceUrl: null, inspection: null, interrupts: null, holds: NO_HOLDS, ...patch,
  };
}

test("start: valid written description is normalized", () => {
  const result = parseStartInput(start);
  assert.deepEqual(result, { ok: true, value: { taskType: "standard_wash", vehicleId: VEHICLE, newVehicle: null, title: "غسيل السيارة", participantIds: [], carWashNames: [], readings: {} } });
});

test("start: the description is optional", () => {
  for (const title of ["", "   ", undefined]) {
    const result = parseStartInput({ ...start, title });
    assert.ok(result.ok && result.value.title === null);
  }
});

test("start: every task type needs a vehicle", () => {
  for (const taskType of [...TASK_TYPES, CUSTOM]) assert.deepEqual(parseStartInput({ ...start, taskType, vehicleId: "" }), { ok: false, error: "vehicleRequired" }, taskType);
});

test("start: each invalid field has its own error", () => {
  const bad = (patch: Record<string, unknown>) => { const result = parseStartInput({ ...start, ...patch }); return result.ok ? null : result.error; };
  assert.equal(bad({ taskType: "inspection" }), "invalidTaskType", "inspection is part of the tasks, not a type");
  assert.equal(bad({ taskType: "photography" }), "invalidTaskType");
  assert.equal(bad({ vehicleId: "" }), "vehicleRequired");
  assert.equal(bad({ vehicleId: "not-a-uuid" }), "invalidVehicle");
  assert.equal(bad({ title: "x" }), "invalidTitle");
  assert.equal(bad({ taskType: "custom_XYZ" }), "invalidTaskType");
  assert.equal(bad({ taskType: "custom_0123" }), "invalidTaskType");
});

const CUSTOM = "custom_0123456789abcdef0123456789abcdef";

test("types added by the Admin: well-formed key, no photos, no inspection", () => {
  const result = parseStartInput({ ...start, taskType: CUSTOM });
  assert.ok(result.ok && result.value.taskType === CUSTOM);
  assert.equal(minPhotos(CUSTOM), 0);
  assert.equal(minPhotos(null), 0);
  assert.equal(minPhotos("deep_wash"), 10);
  assert.equal(isHandover(CUSTOM), false);
});

test("photo rule text: both sides, one side only, or optional", () => {
  const copy = { photoRule: "{before}+{after}={total}", photoRuleBeforeOnly: "before {count}", photoRuleAfterOnly: "after {count}", photoOptional: "optional" };
  const fill = (template: string, values: Record<string, string | number>) => template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
  assert.equal(photoRuleText({ before: 5, after: 3 }, copy, fill), "5+3=8");
  assert.equal(photoRuleText({ before: 2, after: 0 }, copy, fill), "before 2");
  assert.equal(photoRuleText({ before: 0, after: 4 }, copy, fill), "after 4");
  assert.equal(photoRuleText({ before: 0, after: 0 }, copy, fill), "optional");
});

test("task type names: app translation for built-in types, the Admin's name per language for added ones", () => {
  const builtin = { standard_wash: "غسيل عادي", deep_wash: "", vehicle_pickup: "", vehicle_delivery: "", vehicle_transfer: "", refueling: "", other: "" };
  const names = { ar: "تلميع", en: "Polishing", hi: "पॉलिशिंग", ur: "پالش" };
  assert.equal(taskTypeName("standard_wash", null, "en", builtin), "غسيل عادي");
  assert.equal(taskTypeName(CUSTOM, names, "en", builtin), "Polishing");
  assert.equal(taskTypeName(CUSTOM, names, "ur", builtin), "پالش");
  assert.equal(taskTypeName(CUSTOM, null, "ar", builtin), "—");
});

test("start: participants are other Workers' ids, deduplicated and capped", () => {
  const other = "1b4e28ba-2fa1-4d3b-a3f5-ef19b5a7633b";
  const result = parseStartInput({ ...start, participantIds: [other, other.toUpperCase(), ""] });
  assert.ok(result.ok);
  assert.deepEqual(result.value.participantIds, [other]);
  assert.deepEqual(parseStartInput({ ...start, participantIds: ["not-a-uuid"] }), { ok: false, error: "invalidParticipants" });
  const many = Array.from({ length: MAX_PARTICIPANTS + 1 }, (_, index) => `1b4e28ba-2fa1-4d3b-a3f5-${String(index).padStart(12, "0")}`);
  assert.deepEqual(parseStartInput({ ...start, participantIds: many }), { ok: false, error: "invalidParticipants" });
});

test("start: car-wash staff are names, trimmed, single-spaced, deduplicated, and capped", () => {
  const result = parseStartInput({ ...start, carWashNames: ["  محمد   علي ", "محمد علي", "", "سالم"] });
  assert.ok(result.ok);
  assert.deepEqual(result.value.carWashNames, ["محمد علي", "سالم"]);
  assert.deepEqual(parseStartInput({ ...start, carWashNames: ["م"] }), { ok: false, error: "invalidCarWash" });
  assert.deepEqual(parseStartInput({ ...start, carWashNames: ["x".repeat(CAR_WASH_NAME_MAX + 1)] }), { ok: false, error: "invalidCarWash" });
  const many = Array.from({ length: MAX_CAR_WASH_NAMES + 1 }, (_, index) => `عامل ${index}`);
  assert.deepEqual(parseStartInput({ ...start, carWashNames: many }), { ok: false, error: "invalidCarWash" });
});

test("start: a new vehicle is a normalized plate and a branch", () => {
  const branch = "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b";
  const result = parseStartInput({ ...start, vehicleId: "new", newPlate: "  abc   1234 ", newBranchId: branch.toUpperCase() });
  assert.ok(result.ok);
  assert.equal(result.value.vehicleId, null);
  assert.deepEqual(result.value.newVehicle, { plate: "ABC 1234", branchId: branch });
  const bad = (patch: Record<string, unknown>) => { const r = parseStartInput({ ...start, vehicleId: "new", newPlate: "ABC 1", newBranchId: branch, ...patch }); return r.ok ? null : r.error; };
  assert.equal(bad({ newPlate: "A" }), "invalidPlate");
  assert.equal(bad({ newPlate: "A".repeat(21) }), "invalidPlate");
  assert.equal(bad({ newBranchId: "" }), "invalidBranch");
  assert.equal(bad({ newBranchId: "x" }), "invalidBranch");
  const ignored = parseStartInput({ ...start, newPlate: "ZZZ 9", newBranchId: branch });
  assert.ok(ignored.ok && ignored.value.newVehicle === null, "plate fields count only with vehicleId=new");
});

test("photo minimums follow the user's rules", () => {
  assert.equal(MIN_PHOTOS.deep_wash, 10);
  assert.equal(MIN_PHOTOS.vehicle_pickup, 10);
  assert.equal(MIN_PHOTOS.vehicle_delivery, 10);
  assert.equal(MIN_PHOTOS.standard_wash, 5);
  assert.equal(MIN_PHOTOS.other, 0);
  assert.equal(Object.keys(MIN_PHOTOS).length, TASK_TYPES.length);
});

test("a side takes exactly the photos the task asks for, and up to 20 where they are optional", () => {
  assert.equal(photoLimit(5), 5);
  assert.equal(photoLimit(1), 1);
  assert.equal(photoLimit(0), 20);
  assert.equal(photoLimit(null), 20);
});

test("finish: handover needs the full inspection; other types only notes", () => {
  const inspection = { odometerKm: "12345", fuelLevel: "half", damageNotes: " خدش ", condition: { exterior: "issue", interior: "ok", tires: "ok", lights: "ok", glass: "ok" } };
  const ok = parseFinishInput({ notes: "", ...inspection }, "vehicle_pickup");
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.inspection?.odometerKm, 12345);
    assert.equal(ok.value.inspection?.condition.exterior, "issue");
    assert.equal(ok.value.inspection?.damageNotes, "خدش");
  }
  const bad = (patch: Record<string, unknown>) => { const result = parseFinishInput({ ...inspection, ...patch }, "vehicle_delivery"); return result.ok ? null : result.error; };
  assert.equal(bad({ odometerKm: "" }), "invalidOdometer");
  assert.equal(bad({ odometerKm: "-5" }), "invalidOdometer");
  assert.equal(bad({ fuelLevel: "lots" }), "invalidFuel");
  assert.equal(bad({ condition: { exterior: "ok" } }), "invalidCondition");
  assert.equal(bad({ damageNotes: "x".repeat(1001) }), "invalidDamageNotes");
  assert.deepEqual(parseFinishInput({ notes: " تم " }, "standard_wash"), { ok: true, value: { notes: "تم", inspection: null, readings: {} } });
  assert.deepEqual(parseFinishInput({ notes: "x".repeat(1001) }, "standard_wash"), { ok: false, error: "invalidNotes" });
});

test("duration: whole minutes from start to finish, at least 1, capped at 7 days", () => {
  assert.equal(durationMinutes("2026-12-07T08:00:00Z", Date.parse("2026-12-07T08:45:10Z")), 46);
  assert.equal(durationMinutes("2026-12-07T08:00:00Z", Date.parse("2026-12-07T08:00:05Z")), 1);
  assert.equal(durationMinutes("2026-11-01T08:00:00Z", NOW), 7 * 24 * 60);
});

test("voice type is detected from the file bytes", () => {
  assert.equal(detectVoiceType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0]))?.contentType, "audio/webm");
  assert.equal(detectVoiceType(new TextEncoder().encode("OggS...."))?.contentType, "audio/ogg");
  assert.equal(detectVoiceType(new TextEncoder().encode("\0\0\0 ftypM4A "))?.contentType, "audio/mp4");
  assert.equal(detectVoiceType(new TextEncoder().encode("<html>")), null);
});

test("review decision and note", () => {
  assert.equal(parseDecision("approved"), "approved");
  assert.equal(parseDecision("pending"), null);
  assert.deepEqual(parseReviewNote("  "), { ok: true, value: null });
  assert.deepEqual(parseReviewNote(" جيد "), { ok: true, value: "جيد" });
  assert.deepEqual(parseReviewNote("x".repeat(501)), { ok: false });
  assert.deepEqual(parseReviewNote(5), { ok: false });
});

test("review order: pending oldest first, then newest decisions; workers with pending work first", () => {
  const sorted = sortForReview([
    report({ id: "decided-old", status: "approved", createdAt: "2026-12-01T00:00:00Z", reviewedAt: "2026-12-02T00:00:00Z" }),
    report({ id: "pending-new", createdAt: "2026-12-06T00:00:00Z" }),
    report({ id: "decided-new", status: "rejected", createdAt: "2026-12-01T00:00:00Z", reviewedAt: "2026-12-05T00:00:00Z" }),
    report({ id: "pending-old", createdAt: "2026-12-03T00:00:00Z" }),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["pending-old", "pending-new", "decided-new", "decided-old"]);
  const workers = sortWorkers([
    { id: "a", name: "Zaid", branch: null, pending: 0, total: 3, lastSubmittedAt: "2026-12-01T00:00:00Z", lastReviewedAt: "2026-12-04T00:00:00Z" },
    { id: "b", name: "Ali", branch: null, pending: 0, total: 0 },
    { id: "c", name: "Omar", branch: null, pending: 2, total: 2, lastSubmittedAt: "2026-12-02T00:00:00Z" },
    { id: "d", name: "Badr", branch: null, pending: 1, total: 1, lastSubmittedAt: "2026-12-05T00:00:00Z" },
    { id: "e", name: "Hadi", branch: null, pending: 0, total: 5, lastSubmittedAt: "2026-12-06T00:00:00Z", lastReviewedAt: "2026-12-06T01:00:00Z" },
    { id: "f", name: "Basel", branch: null, pending: 0, total: 0 },
  ], "en");
  // Pending first (latest submission first), then latest activity first, then nothing recorded by name.
  assert.deepEqual(workers.map((worker) => worker.id), ["d", "c", "e", "a", "b", "f"]);
});

test("summarizeToday: in progress first, each task once, cancelled hidden; only today's finished tasks count", () => {
  const active = report({ id: "active", status: "in_progress", completedAt: null, durationMinutes: null, startedAt: "2026-12-07T08:00:00Z" });
  const done = report({ id: "done", durationMinutes: 30, completedAt: "2026-12-07T07:00:00Z" });
  const yesterday = report({ id: "yesterday", durationMinutes: 99, startedAt: "2026-12-06T20:00:00Z", completedAt: "2026-12-06T20:30:00Z" });
  const cancelled = report({ id: "cancelled", status: "cancelled", completedAt: null, durationMinutes: null });
  const result = summarizeToday([done, active, yesterday, cancelled, done], NOW);
  assert.deepEqual(result.today.map((item) => item.id), ["active", "done", "yesterday"]);
  assert.equal(result.completedToday, 1);
  assert.equal(result.minutesToday, 30);
  const closed = summarizeToday([done, { ...done, id: "closed", durationMinutes: 90, autoClosed: true }], NOW);
  assert.deepEqual([closed.today.length, closed.completedToday, closed.minutesToday], [2, 1, 120], "closed by the system: shown, not completed");
});

test("a task recorded without review counts as finished but is not submitted to Follow-up", () => {
  assert.equal(isFinished("recorded"), true);
  assert.equal(isSubmitted("recorded"), false);
  assert.equal(isFinished("pending"), true);
  assert.equal(isFinished("in_progress"), false);
});

test("groupByDay: Saudi days by finish (else start), today and yesterday labelled, no duplicates", () => {
  // 2026-12-07 00:30 Saudi time is 2026-12-06T21:30Z: it belongs to the 7th.
  const early = report({ id: "early", completedAt: "2026-12-06T21:30:00Z" });
  const active = report({ id: "active", status: "in_progress", completedAt: null, durationMinutes: null, startedAt: "2026-12-07T08:00:00Z" });
  const yesterday = report({ id: "y", completedAt: "2026-12-06T12:00:00Z" });
  const old = report({ id: "o", completedAt: "2026-12-01T12:00:00Z" });
  const days = groupByDay([old, early, yesterday, active, early], NOW, taskTime);
  assert.deepEqual(days.map((day) => [day.key, day.when, day.items.map((item) => item.id)]), [
    ["2026-12-07", "today", ["active", "early"]],
    ["2026-12-06", "yesterday", ["y"]],
    ["2026-12-01", "earlier", ["o"]],
  ]);
});

test("allotted time: on time up to and including the target; no target or unfinished → no flag", () => {
  assert.equal(finishedOnTime(report({ id: "a", durationMinutes: 30, allottedMinutes: 30 })), true);
  assert.equal(finishedOnTime(report({ id: "b", durationMinutes: 31, allottedMinutes: 30 })), false);
  assert.equal(finishedOnTime(report({ id: "c", durationMinutes: 31, allottedMinutes: null })), null);
  assert.equal(finishedOnTime(report({ id: "d", durationMinutes: null, allottedMinutes: 30, status: "in_progress" })), null);
});

test("review points: whole 0–10 (required on approval by the action)", () => {
  for (const empty of [undefined, null, ""]) assert.deepEqual(parseReviewRating(empty), { ok: true, value: null });
  assert.deepEqual(parseReviewRating(0), { ok: true, value: 0 });
  assert.deepEqual(parseReviewRating("0"), { ok: true, value: 0 });
  assert.deepEqual(parseReviewRating("10"), { ok: true, value: 10 });
  for (const bad of [-1, 11, "11", "05", 3.5, "x", "1e0", {}]) assert.deepEqual(parseReviewRating(bad), { ok: false }, String(bad));
});

test("wash types: built-in washes and Admin-added types named as a wash, in any language", () => {
  assert.equal(isWashTaskType("standard_wash", null), true);
  assert.equal(isWashTaskType("deep_wash", null), true);
  for (const key of ["vehicle_pickup", "vehicle_delivery", "vehicle_transfer", "refueling", "other"]) assert.equal(isWashTaskType(key, null), false);
  const names = (name: string) => ({ ar: name, en: name, hi: name, ur: name });
  assert.equal(isWashTaskType("custom_a", names("غسيل")), true);
  assert.equal(isWashTaskType("custom_b", { ...names("فحص"), en: "Interior cleaning" }), true);
  assert.equal(isWashTaskType("custom_c", names("فحص الإطارات")), false);
  assert.equal(isWashTaskType("custom_d", null), false);
});

test("time on hold is not part of a task's duration (2026-12-20)", () => {
  const started = "2026-12-20T08:00:00Z";
  const end = Date.parse("2026-12-20T09:00:00Z");
  assert.equal(durationMinutes(started, end), 60);
  assert.equal(durationMinutes(started, end, 15 * 60_000), 45);
  assert.equal(durationMinutes(started, end, 60 * 60_000), 1, "never below one minute");
});

test("a task in progress: description and notes can be corrected within the limits", () => {
  assert.deepEqual(parseTaskEdit({ title: "changed", notes: " a\nb " }), { ok: true, value: { notes: "a\nb" } }, "the description is never taken from the form");
  assert.deepEqual(parseTaskEdit({ notes: "" }), { ok: true, value: { notes: null } });
  assert.deepEqual(parseTaskEdit({ notes: "x".repeat(1001) }), { ok: false, error: "invalidNotes" });
});

test("Follow-up's list goes on after the last task: by submission while awaiting review, by decision after that", () => {
  const base = { id: "a", createdAt: "2026-12-01T08:00:00Z", reviewedAt: null };
  assert.deepEqual(reviewCursor({ ...base, status: "pending" }), { phase: "pending", at: base.createdAt, id: "a" });
  assert.deepEqual(reviewCursor({ ...base, status: "approved", reviewedAt: "2026-12-02T08:00:00Z" }), { phase: "decided", at: "2026-12-02T08:00:00Z", id: "a" });
});

const PRESSURE = "custom_0a1b2c3d";
const COOLANT = "custom_ffffffff";
const keys = (asked: readonly { key: string }[]) => asked.map(({ key }) => key);

test("readings: each side asks for its own, the added ones last", () => {
  const rule = { oil: "after", odometer: "both", fuel: "before", custom: [{ id: PRESSURE, name: "ضغط الإطارات", kind: "number", timing: "before" }, { id: COOLANT, name: "ماء الرديتر", kind: "level", timing: "both" }] } as const;
  assert.deepEqual(keys(readingsAsked(rule, "before")), ["odometer", "fuel", PRESSURE, COOLANT]);
  assert.deepEqual(readingsAsked(rule, "after"), [{ key: "odometer", kind: "odometer", name: null }, { key: "oil", kind: "level", name: null }, { key: COOLANT, kind: "level", name: "ماء الرديتر" }]);
  assert.deepEqual(readingsAsked({}, "before"), []);
  assert.deepEqual(readingsAsked(undefined, "after"), []);
  assert.deepEqual(keys(finishReadingsAsked(rule, "standard_wash")), ["odometer", "oil", COOLANT]);
  assert.deepEqual(keys(finishReadingsAsked(rule, "vehicle_pickup")), ["oil", COOLANT], "the inspection already asks for the odometer");
});

test("readings: exactly those asked are taken, each of its own kind", () => {
  const rule = { odometer: "before", fuel: "before", oil: "before", custom: [{ id: PRESSURE, name: "ضغط الإطارات", kind: "number", timing: "before" }] } as const;
  const good = { odometer: "120500", fuel: "quarter", oil: "full", [PRESSURE]: "32.5" };
  const take = (patch: Record<string, string>) => { const result = takeReadings({ ...good, ...patch }, readingsAsked(rule, "before")); return result.ok ? result.value : result.error; };
  assert.deepEqual(take({ [COOLANT]: "half" }), { odometer: 120500, fuel: "quarter", oil: "full", [PRESSURE]: 32.5 }, "one that is not asked is dropped");
  assert.deepEqual(take({ odometer: "0", [PRESSURE]: "0" }), { odometer: 0, fuel: "quarter", oil: "full", [PRESSURE]: 0 });
  for (const odometer of ["", "12.5", "2000001", "-1"]) assert.equal(take({ odometer }), "invalidOdometer", odometer);
  assert.equal(take({ fuel: "lots" }), "invalidFuel");
  assert.equal(take({ oil: "" }), "invalidOil");
  for (const value of ["", "half", "1.234", "-3", "1000000001", "1e5"]) assert.equal(take({ [PRESSURE]: value }), "invalidReading", value);
  assert.deepEqual(takeReadings({}, []), { ok: true, value: {} }, "nothing asked, nothing needed");
});

test("readings: a form's fields are kept as typed, unknown ones dropped", () => {
  const result = parseStartInput({ ...start, readings: { odometer: " 120500 ", [PRESSURE]: "32", tires: "4", custom_x: "1" } });
  assert.deepEqual(result.ok && result.value.readings, { odometer: "120500", [PRESSURE]: "32" });
  const finish = parseFinishInput({ readings: { oil: "half" }, odometerKm: "900", fuelLevel: "full", condition: { exterior: "ok", interior: "ok", tires: "ok", lights: "ok", glass: "ok" } }, "vehicle_delivery");
  assert.deepEqual(finish.ok && finish.value.readings, { oil: "half", odometer: "900", fuel: "full" }, "a handover's inspection counts as its readings");
});

test("the limit people are told is the one the database closes tasks at", () => {
  const sql = readFileSync(join(process.cwd(), "supabase", "migrations", "20261229120000_task_time_limit.sql"), "utf8");
  assert.ok(sql.includes(`r.allotted_minutes * ${AUTO_CLOSE_TIMES} AS minutes`));
  assert.ok(sql.includes(`a.duration_minutes * ${AUTO_CLOSE_TIMES} AS minutes`));
});

test("start form: the last vehicles come first, once each, and only those still offered", () => {
  const vehicles = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  const on = (...ids: (string | null)[]) => ids.map((vehicleId) => ({ taskType: null, vehicleId }));
  const ordered = recentVehiclesFirst(vehicles, on("e", null, "gone", "c", "e"));
  assert.deepEqual(ordered.map((vehicle) => vehicle.id), ["e", "c", "a", "b", "d", "f"]);
  assert.deepEqual(recentVehiclesFirst(vehicles, on("f", "e", "d", "c", "b", "a")).map((vehicle) => vehicle.id), ["f", "e", "d", "c", "a", "b"], `${RECENT_VEHICLES} at most`);
  assert.deepEqual(recentVehiclesFirst(vehicles, []), vehicles);
});

test("start form: the types done most come first, the others keep their order", () => {
  const types = ["x", "y", "z", "w"].map((key) => ({ key }));
  const did = (...keys: (string | null)[]) => keys.map((taskType) => ({ taskType, vehicleId: null }));
  assert.deepEqual(usualTypesFirst(types, did("z", "w", "z", null, "hidden")).map((type) => type.key), ["z", "w", "x", "y"]);
  assert.deepEqual(usualTypesFirst(types, []), types);
});

test("the countdown of a task stands still during a pause and ends at zero", () => {
  const start = Date.parse("2026-12-29T08:00:00Z");
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const left = (minutes: number, holds: readonly Hold[] = [], allottedMinutes: number | null = 30) => {
    const ms = timeLeftMs({ startedAt: at(0), allottedMinutes, holds: summarizeHolds(holds, start + minutes * 60_000) }, start + minutes * 60_000);
    return ms === null ? null : ms / 60_000;
  };
  const hold: Hold = { reason: "Parts", voiceUrl: null, needsApproval: false, decidedBy: null, status: "granted", requestedAt: at(10), startedAt: at(10), endsAt: at(25), endedAt: null, openEnded: false, byAdmin: false, priority: null };
  assert.deepEqual([left(-2), left(0), left(12.5), left(30), left(45)], [30, 30, 17.5, 0, 0]);
  assert.equal(left(12, [], null), null, "a task without a time has no countdown");
  assert.deepEqual([left(10, [hold]), left(20, [hold]), left(25, [hold]), left(30, [hold])], [20, 20, 20, 15]);
  assert.equal(left(30, [{ ...hold, endedAt: at(14) }]), 4, "ended earlier");
  assert.equal(left(500, [{ ...hold, endsAt: null, openEnded: true }]), 20, "open-ended");
  assert.equal(left(20, [{ ...hold, status: "requested", startedAt: null, endsAt: null }]), 10, "a request is not a pause");
});

test("a late task says how long until it closes by itself, pauses left out as the database leaves them out", () => {
  const start = Date.parse("2026-12-30T08:00:00Z");
  const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
  const closes = (minutes: number, holds: readonly Hold[] = [], allottedMinutes: number | null = 30) => {
    const now = start + minutes * 60_000;
    const ms = closesInMs({ startedAt: at(0), allottedMinutes, holds: summarizeHolds(holds, now) }, now);
    return ms === null ? null : ms / 60_000;
  };
  const hold: Hold = { reason: "Parts", voiceUrl: null, needsApproval: false, decidedBy: null, status: "granted", requestedAt: at(10), startedAt: at(10), endsAt: at(25), endedAt: null, openEnded: false, byAdmin: false, priority: null };
  assert.deepEqual([closes(-2), closes(0), closes(30), closes(89.5), closes(90), closes(200)], [90, 90, 60, 0.5, 0, 0]);
  assert.equal(closes(12, [], null), null, "a task without a time never closes");
  assert.deepEqual([closes(20, [hold]), closes(40, [hold])], [80, 65]);
  assert.equal(closes(60, [{ ...hold, requestedAt: at(5) }]), 50, "from the moment it was asked for");
  assert.equal(closes(60, [{ ...hold, priority: "open" }]), 80, "stands still while the higher-priority task is open");
  assert.equal(closes(60, [{ ...hold, priority: "done", priorityDoneAt: at(35) }]), 55, "until that task is done");
  assert.equal(closes(60, [hold, { ...hold, requestedAt: at(20), startedAt: at(20), endsAt: at(35) }]), 55, "an overlap counts once");
  assert.equal(closes(60, [{ ...hold, status: "requested", startedAt: null, endsAt: null }]), 30, "a request is not a pause");
});

test("takenPlates: the same type today only, by the Saudi day, whatever the plate's spelling", () => {
  const task = (plate: string, taskType: string, at: string) => ({ id: plate + at, plate, taskType, at });
  // 2026-12-06T20:59Z is still yesterday in Saudi Arabia, 21:00Z is today.
  const tasks = [task("1234 ا ب ح", "standard_wash", "2026-12-06T21:00:00Z"), task("4321 د م ر", "standard_wash", "2026-12-06T20:59:00Z"), task("5555 ا ب ح", "deep_wash", "2026-12-07T08:00:00Z")];
  assert.deepEqual([...takenPlates(tasks, "standard_wash", NOW)], [plateKey("ابح 1234")]);
  assert.equal(takenPlates(tasks, "", NOW).size, 0);
});
