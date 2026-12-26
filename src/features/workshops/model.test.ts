import { test } from "node:test";
import assert from "node:assert/strict";
import { averageScore, parseRating, parseWorkshopForm, ratingScore, searchWorkshops, workshopPerformance, workshopState, type WorkshopSummary } from "./model";

test("workshop form: name, phone, and technicians for internal workshops", () => {
  assert.deepEqual(parseWorkshopForm({ name: "x", kind: "external" }), { ok: false, error: "name" });
  assert.deepEqual(parseWorkshopForm({ name: "ورشة", kind: "internal" }), { ok: false, error: "technicians" });
  assert.deepEqual(parseWorkshopForm({ name: "ورشة", kind: "external", contactPhone: "abc" }), { ok: false, error: "phone" });
  assert.deepEqual(parseWorkshopForm({ name: "ورشة", kind: "other" }), { ok: false, error: "invalid" });
  const ok = parseWorkshopForm({ name: "  ورشة   الرياض ", kind: "internal", technicians: "أحمد\nأحمد\nخالد", contactPhone: "+966 50 123 4567" });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.name, "ورشة الرياض");
    assert.deepEqual(ok.value.technicians, ["أحمد", "خالد"]);
    assert.equal(ok.value.branchId, null);
    assert.equal(ok.value.contactPhone, "+966501234567");
  }
});

test("ratings: four 1–10 integers, averaged to one decimal", () => {
  assert.equal(parseRating({ quality: 5, speed: 4, cost: 3 }), null);
  assert.equal(parseRating({ quality: 11, speed: 4, cost: 3, service: 4 }), null);
  assert.equal(parseRating({ quality: 0, speed: 4, cost: 3, service: 4 }), null);
  assert.deepEqual(parseRating({ quality: 10, speed: 9, cost: 6, service: 7 }), { quality: 10, speed: 9, cost: 6, service: 7 });
  const rating = parseRating({ quality: "5", speed: "4", cost: "3", service: "4" });
  assert.deepEqual(rating, { quality: 5, speed: 4, cost: 3, service: 4 });
  assert.equal(ratingScore(rating!), 4);
  assert.equal(averageScore([]), null);
  assert.equal(averageScore([rating!, { quality: 5, speed: 5, cost: 5, service: 4 }]), 4.4);
});

test("state and performance", () => {
  assert.equal(workshopState("inactive", 3), "inactive");
  assert.equal(workshopState("active", 1), "late");
  assert.equal(workshopState("active", 0), "active");
  const perf = workshopPerformance([
    { vehicleId: "v1", stage: "closed", estimatedCost: 100, actualCost: 150, workshopEntryAt: "2026-12-01T00:00:00Z", openedAt: "2026-11-30T00:00:00Z", closedAt: "2026-12-02T00:00:00Z" },
    { vehicleId: "v1", stage: "in_progress", estimatedCost: 50, actualCost: null, workshopEntryAt: null, openedAt: "2026-12-03T00:00:00Z", closedAt: null },
    { vehicleId: "v2", stage: "detected", estimatedCost: null, actualCost: null, workshopEntryAt: null, openedAt: "2026-12-03T00:00:00Z", closedAt: null },
  ]);
  assert.deepEqual(perf, { openCards: 2, closedCards: 1, totalCost: 200, averageCost: 100, averageDurationHours: 24, vehiclesServed: 2 });
});

test("search matches name, branch, address, and contact; filters by kind and state", () => {
  const base: WorkshopSummary = { id: "1", name: "", kind: "external", status: "active", state: "active", branchId: null, branchName: null, address: null, contactName: null, contactPhone: null, technicians: [], notes: null, createdAt: "", updatedAt: "", hasGeofence: false, canEdit: true, openCards: 0, vehiclesAtWorkshop: 0, pastDueCards: 0, ratingAverage: null, ratingCount: 0, myRating: null };
  const list: WorkshopSummary[] = [
    { ...base, id: "1", name: "Jeddah Garage", branchName: "جدة" },
    { ...base, id: "2", name: "Diesel", branchName: "الرياض", kind: "internal", state: "late", contactName: "Khalid" },
  ];
  assert.deepEqual(searchWorkshops(list, "khalid", "", "").map((w) => w.id), ["2"]);
  assert.deepEqual(searchWorkshops(list, "", "external", "").map((w) => w.id), ["1"]);
  assert.deepEqual(searchWorkshops(list, "", "", "late").map((w) => w.id), ["2"]);
});
