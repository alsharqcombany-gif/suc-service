import { test } from "node:test";
import assert from "node:assert/strict";
import type { CardSummary } from "../maintenance/model";
import { buildVehicleRows, EMPTY_VEHICLE_FILTERS, filterVehicles, vehicleStats, withoutMoney, type VehicleRecord } from "./model";

const NOW = Date.parse("2026-12-07T09:00:00Z");

const vehicle = (id: string, extra: Partial<VehicleRecord> = {}): VehicleRecord => ({
  id, plate: `P-${id}`, description: null, status: "operational", branchId: "b1", branchName: "الرياض",
  supervisorId: "s1", supervisorName: "أحمد", updatedAt: "2026-12-01T00:00:00Z", ...extra,
});

const card = (id: string, vehicleId: string, extra: Partial<CardSummary> = {}): CardSummary => ({
  id, number: 1000, title: "t", plate: "p", vehicleId, branchId: "b1", branchName: "الرياض", faultType: "damage", faultTypeNames: null, priority: "medium",
  stage: "in_progress", holdReason: null, holdNote: null, holdResumeStage: null, centerId: "c1", centerName: "ورشة", centerKind: "external",
  dueAt: null, workshopEntryAt: "2026-12-02T00:00:00Z", followUpAfterHours: null, estimatedCost: 500, actualCost: 450,
  openedAt: "2026-12-02T00:00:00Z", stageChangedAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-05T00:00:00Z", closedAt: null, ...extra,
});

test("vehicle rows: open card details, late flag, card count, latest activity, and bookmark", () => {
  const rows = buildVehicleRows(
    [vehicle("v1", { status: "in_maintenance" }), vehicle("v2")],
    [card("c1", "v1", { dueAt: "2026-12-06T00:00:00Z" }), card("c0", "v1", { stage: "closed", updatedAt: "2026-12-06T12:00:00Z" })],
    new Set(["v2"]),
    NOW,
  );
  const [v1, v2] = rows;
  assert.equal(v1.id, "v1", "most recent activity first");
  assert.equal(v1.openCardId, "c1");
  assert.equal(v1.centerName, "ورشة");
  assert.equal(v1.late, true);
  assert.equal(v1.cardCount, 2);
  assert.equal(v1.lastActivityAt, "2026-12-06T12:00:00.000Z");
  assert.equal(v1.saved, false);
  assert.equal(v2.openCardId, null);
  assert.equal(v2.late, false);
  assert.equal(v2.saved, true);
});

test("vehicle stats and filters", () => {
  const rows = buildVehicleRows(
    [vehicle("v1"), vehicle("v2", { status: "needs_follow_up", branchId: "b2", supervisorId: null, supervisorName: null }), vehicle("v3")],
    [card("c1", "v1"), card("c3", "v3", { stage: "to_workshop", dueAt: "2026-12-01T00:00:00Z", faultType: "accident" })],
    new Set(),
    NOW,
  );
  assert.deepEqual(vehicleStats(rows), { total: 3, atWorkshop: 1, openCards: 2, needsAction: 2 });
  assert.deepEqual(filterVehicles(rows, { ...EMPTY_VEHICLE_FILTERS, status: "late" }).map((row) => row.id), ["v3"]);
  assert.deepEqual(filterVehicles(rows, { ...EMPTY_VEHICLE_FILTERS, branchId: "b2" }).map((row) => row.id), ["v2"]);
  assert.deepEqual(filterVehicles(rows, { ...EMPTY_VEHICLE_FILTERS, faultType: "accident" }).map((row) => row.id), ["v3"]);
  assert.deepEqual(filterVehicles(rows, { ...EMPTY_VEHICLE_FILTERS, query: "p-v2" }).map((row) => row.id), ["v2"]);
  assert.equal(filterVehicles(rows, { ...EMPTY_VEHICLE_FILTERS, supervisorId: "s1" }).length, 2);
});

test("money is removed for viewers without reports:financial", () => {
  const stripped = withoutMoney(card("c1", "v1"));
  assert.equal(stripped.estimatedCost, null);
  assert.equal(stripped.actualCost, null);
  assert.equal(stripped.title, "t");
});
