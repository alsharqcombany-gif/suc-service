import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowedTransitions,
  canTransition,
  cardErrorFromDb,
  cardStats,
  filterCards,
  isPastDue,
  nextFollowUpAt,
  paginate,
  parseCardForm,
  parseDueDate,
  parseInspection,
  parseLocalDateTime,
  parseStageInput,
  parseTechnicians,
  sortCards,
  EMPTY_FILTERS,
  type CardSummary,
} from "./model";
import { ROLE_PERMISSIONS, hasPermission } from "../auth/permissions";

const CENTER = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

function card(overrides: Partial<CardSummary>): CardSummary {
  return {
    id: "c", number: 1001, title: "t", plate: "ABC 1", vehicleId: "v", branchId: BRANCH, branchName: "B",
    faultType: "damage", faultTypeNames: null, priority: "medium", stage: "detected", holdReason: null, holdNote: null, holdResumeStage: null,
    centerId: null, centerName: null, centerKind: null, dueAt: null, workshopEntryAt: null, followUpAfterHours: null,
    estimatedCost: null, actualCost: null, openedAt: "2026-12-01T00:00:00Z", stageChangedAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z", closedAt: null, ...overrides,
  };
}

test("workflow moves one step forward or on hold, never back", () => {
  assert.deepEqual(allowedTransitions("detected", null), ["to_workshop", "on_hold"]);
  assert.deepEqual(allowedTransitions("returning", null), ["closed", "on_hold"]);
  assert.deepEqual(allowedTransitions("closed", null), []);
  assert.equal(canTransition("in_progress", null, "detected"), false);
  assert.equal(canTransition("detected", null, "inspection"), false);
});

test("a held card resumes where it stopped or one step after", () => {
  assert.deepEqual(allowedTransitions("on_hold", "in_progress"), ["in_progress", "inspection"]);
  assert.equal(canTransition("on_hold", "in_progress", "cleaning"), false);
  assert.equal(canTransition("on_hold", "returning", "closed"), true);
});

test("database errors map to card errors", () => {
  assert.equal(cardErrorFromDb("suc:open_card_exists"), "open_card_exists");
  assert.equal(cardErrorFromDb("ERROR: suc:stale"), "stale");
  assert.equal(cardErrorFromDb("suc:unknown_code"), null);
  assert.equal(cardErrorFromDb(undefined), null);
});

test("Saudi local times convert to UTC", () => {
  assert.equal(parseLocalDateTime("2026-12-06T10:30"), "2026-12-06T07:30:00.000Z");
  assert.equal(parseLocalDateTime(""), null);
  assert.equal(parseLocalDateTime("2026-02-30T10:00"), undefined);
  assert.equal(parseDueDate("2026-12-06"), "2026-12-06T20:59:00.000Z");
});

test("technicians are split per line or comma and de-duplicated", () => {
  assert.deepEqual(parseTechnicians("أحمد\nخالد، أحمد ,  سامي  "), ["أحمد", "خالد", "سامي"]);
  assert.equal(parseTechnicians(Array.from({ length: 31 }, (_, i) => `t${i}`).join("\n")), null);
});

test("card form validates required fields and the internal-workshop technician rule", () => {
  const base = { plate: " abc   123 ", branchId: BRANCH, description: "فرامل", faultType: "damage", priority: "high" };
  const ok = parseCardForm(base, { requireVehicle: true, internalCenterIds: new Set() });
  assert.ok(ok.ok);
  if (ok.ok) assert.equal(ok.value.plate, "ABC 123");
  assert.deepEqual(parseCardForm({ ...base, plate: "" }, { requireVehicle: true, internalCenterIds: new Set() }), { ok: false, error: "plate" });
  assert.deepEqual(parseCardForm({ ...base, description: "x" }, { requireVehicle: true, internalCenterIds: new Set() }), { ok: false, error: "description" });
  assert.deepEqual(parseCardForm({ ...base, priority: "low" }, { requireVehicle: true, internalCenterIds: new Set() }), { ok: false, error: "invalid" });
  assert.deepEqual(parseCardForm({ ...base, centerId: CENTER }, { requireVehicle: true, internalCenterIds: new Set([CENTER]) }), { ok: false, error: "technicians" });
  assert.ok(parseCardForm({ ...base, centerId: CENTER, technicians: "أحمد" }, { requireVehicle: true, internalCenterIds: new Set([CENTER]) }).ok);
  assert.deepEqual(parseCardForm({ ...base, followUpAfterHours: "1.5" }, { requireVehicle: true, internalCenterIds: new Set() }), { ok: false, error: "invalid" });
  assert.deepEqual(parseCardForm({ ...base, estimatedCost: "-1" }, { requireVehicle: true, internalCenterIds: new Set() }), { ok: false, error: "invalid" });
  // Editing does not need the plate or branch.
  assert.ok(parseCardForm({ description: "عطل", faultType: "periodic", priority: "medium" }, { requireVehicle: false, internalCenterIds: new Set() }).ok);
});

test("stage input requires a hold reason, and a note for “other”", () => {
  assert.deepEqual(parseStageInput({ next: "on_hold" }), { ok: false, error: "hold_reason" });
  assert.deepEqual(parseStageInput({ next: "on_hold", holdReason: "other", holdNote: " " }), { ok: false, error: "hold_reason" });
  assert.ok(parseStageInput({ next: "on_hold", holdReason: "parts" }).ok);
  assert.deepEqual(parseStageInput({ next: "reopened" }), { ok: false, error: "invalid_transition" });
  const forward = parseStageInput({ next: "to_workshop", holdReason: "parts" });
  assert.ok(forward.ok && forward.value.holdReason === null);
});

test("inspection needs a result and both yes/no answers", () => {
  assert.deepEqual(parseInspection({ result: "ok", resolved: "yes" }), { ok: false, error: "inspection" });
  const parsed = parseInspection({ result: "تم الإصلاح", resolved: "yes", recurring: "no" });
  assert.ok(parsed.ok && parsed.value.resolved && !parsed.value.recurring);
});

test("follow-up counts from the later of the stage change and workshop entry", () => {
  assert.equal(nextFollowUpAt(card({ followUpAfterHours: 24, stageChangedAt: "2026-12-01T00:00:00Z", workshopEntryAt: "2026-12-02T00:00:00Z" })), "2026-12-03T00:00:00.000Z");
  assert.equal(nextFollowUpAt(card({ followUpAfterHours: 24, stage: "closed" })), null);
  assert.equal(nextFollowUpAt(card({})), null);
});

test("past due, filters, sorting, pagination, and stats", () => {
  const now = Date.parse("2026-12-06T00:00:00Z");
  const cards = [
    card({ id: "a", number: 1001, plate: "AAA 1", priority: "medium", dueAt: "2026-12-01T00:00:00Z", stage: "in_progress", updatedAt: "2026-12-05T00:00:00Z" }),
    card({ id: "b", number: 1002, plate: "BBB 2", priority: "urgent", stage: "on_hold", holdReason: "parts", holdResumeStage: "in_progress", updatedAt: "2026-12-04T00:00:00Z" }),
    card({ id: "c", number: 1003, plate: "CCC 3", priority: "high", stage: "closed", dueAt: "2026-12-01T00:00:00Z", centerId: CENTER, centerName: "ورشة", updatedAt: "2026-12-06T00:00:00Z" }),
  ];
  assert.equal(isPastDue(cards[0], now), true);
  assert.equal(isPastDue(cards[2], now), false);
  assert.deepEqual(filterCards(cards, { ...EMPTY_FILTERS, query: "mc-1002" }).map((c) => c.id), ["b"]);
  assert.deepEqual(filterCards(cards, { ...EMPTY_FILTERS, query: "ورشة" }).map((c) => c.id), ["c"]);
  assert.deepEqual(filterCards(cards, { ...EMPTY_FILTERS, stage: "open" }).map((c) => c.id), ["a", "b"]);
  assert.deepEqual(sortCards(cards, "priority").map((c) => c.id), ["b", "c", "a"]);
  assert.deepEqual(sortCards(cards, "updated").map((c) => c.id), ["c", "a", "b"]);
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 9, 2), { items: [5], page: 3, pages: 3 });
  assert.deepEqual(cardStats(cards, now), { active: 2, atWorkshop: 1, onHold: 1, closed: 1, pastDue: 1 });
});

test("Maintenance Supervisor holds the module permissions; other business roles do not", () => {
  for (const permission of ["maintenance:manage", "workshops:manage", "trips:own"] as const) {
    assert.equal(hasPermission("supervisor", permission), true);
    assert.equal(hasPermission("developer", permission), permission === "trips:own", `developer ${permission} (2026-12-26)`);
    // Workers (2026-12-09) and Drivers (2026-12-10) hold trips:own for their own trips.
    const others = permission === "trips:own" ? (["admin", "followup"] as const) : (["admin", "followup", "worker", "driver"] as const);
    for (const role of others) assert.equal(ROLE_PERMISSIONS[role].includes(permission), false, `${role} ${permission}`);
  }
});
