import { test } from "node:test";
import assert from "node:assert/strict";
import { busyWorkshops, cardAlert, cardAlerts, daysPastDue, dashboardCards, navCardCounts, supervisorMetrics } from "./dashboard";
import type { CardSummary } from "./model";
import type { WorkshopSummary } from "@/features/workshops/model";

const NOW = Date.parse("2026-12-07T09:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const card = (id: string, extra: Partial<CardSummary> = {}): CardSummary => ({
  id, number: 1000, title: "عطل", plate: `P-${id}`, vehicleId: `v-${id}`, branchId: "b1", branchName: "الرياض",
  faultType: "damage", faultTypeNames: null, priority: "medium", stage: "in_progress", holdReason: null, holdNote: null, holdResumeStage: null,
  centerId: "c1", centerName: "ورشة", centerKind: "external", dueAt: null, workshopEntryAt: null, followUpAfterHours: null,
  estimatedCost: null, actualCost: null, openedAt: iso(NOW - 2 * DAY), stageChangedAt: iso(NOW - HOUR), updatedAt: iso(NOW - HOUR), closedAt: null,
  ...extra,
});

const workshop = (id: string, extra: Partial<WorkshopSummary> = {}): WorkshopSummary => ({
  id, name: `W-${id}`, kind: "external", status: "active", state: "active", branchId: null, branchName: null, address: null,
  contactName: null, contactPhone: null, technicians: [], notes: null, createdAt: iso(NOW), updatedAt: iso(NOW), hasGeofence: false,
  canEdit: false, openCards: 0, vehiclesAtWorkshop: 0, pastDueCards: 0, ratingAverage: null, ratingCount: 0, myRating: null, ...extra,
});

test("metrics: stage groups, past due, and average closed cost (actual before estimate)", () => {
  const cards = [
    card("1", { stage: "detected" }),
    card("2", { stage: "to_workshop", dueAt: iso(NOW - DAY) }),
    card("3", { stage: "in_progress" }),
    card("4", { stage: "inspection" }),
    card("5", { stage: "cleaning" }),
    card("6", { stage: "on_hold" }),
    card("7", { stage: "returning" }),
    card("8", { stage: "closed", actualCost: 1000, estimatedCost: 5000, dueAt: iso(NOW - DAY) }),
    card("9", { stage: "closed", estimatedCost: 2000 }),
    card("10", { stage: "closed" }),
  ];
  const metrics = supervisorMetrics(cards, NOW);
  assert.equal(metrics.total, 10);
  assert.equal(metrics.open, 7);
  assert.equal(metrics.pending, 2);
  assert.equal(metrics.inProgress, 1);
  assert.equal(metrics.testing, 2);
  assert.equal(metrics.onHold, 1);
  assert.equal(metrics.returning, 1);
  assert.equal(metrics.closed, 3);
  assert.equal(metrics.pastDue, 1, "closed cards are never past due");
  assert.equal(metrics.averageClosedCost, 1500);
  assert.equal(metrics.costedClosed, 2);
  assert.equal(supervisorMetrics([], NOW).averageClosedCost, null);
});

test("table: open cards only, past due first, then priority, then latest update", () => {
  const rows = dashboardCards([
    card("a", { priority: "medium", updatedAt: iso(NOW - HOUR) }),
    card("b", { priority: "urgent", updatedAt: iso(NOW - 3 * HOUR) }),
    card("c", { priority: "medium", dueAt: iso(NOW - DAY) }),
    card("d", { priority: "urgent", updatedAt: iso(NOW - 2 * HOUR) }),
    card("e", { stage: "closed", priority: "urgent" }),
  ], NOW);
  assert.deepEqual(rows.map((row) => row.id), ["c", "d", "b", "a"]);
});

test("days past due: whole days, at least 1, 0 when on time or closed", () => {
  assert.equal(daysPastDue(card("a", { dueAt: iso(NOW - HOUR) }), NOW), 1);
  assert.equal(daysPastDue(card("a", { dueAt: iso(NOW - 3 * DAY - HOUR) }), NOW), 3);
  assert.equal(daysPastDue(card("a", { dueAt: iso(NOW + DAY) }), NOW), 0);
  assert.equal(daysPastDue(card("a", { stage: "closed", dueAt: iso(NOW - DAY) }), NOW), 0);
});

test("alerts: one per card, most severe kind wins", () => {
  assert.equal(cardAlert(card("a", { stage: "on_hold", dueAt: iso(NOW - DAY) }), NOW)?.kind, "past_due");
  assert.equal(cardAlert(card("a", { stage: "on_hold" }), NOW)?.kind, "on_hold");
  assert.equal(cardAlert(card("a", { followUpAfterHours: 2, stageChangedAt: iso(NOW - 3 * HOUR) }), NOW)?.kind, "follow_up");
  assert.equal(cardAlert(card("a", { followUpAfterHours: 2, stageChangedAt: iso(NOW - HOUR) }), NOW), null);
  assert.equal(cardAlert(card("a", { stage: "detected", openedAt: iso(NOW - 25 * HOUR) }), NOW)?.kind, "not_started");
  assert.equal(cardAlert(card("a", { stage: "detected", openedAt: iso(NOW - 23 * HOUR) }), NOW), null);
  assert.equal(cardAlert(card("a", { stage: "closed", dueAt: iso(NOW - DAY) }), NOW), null);
});

test("alerts: ordered by severity, then the oldest condition first", () => {
  const alerts = cardAlerts([
    card("hold", { stage: "on_hold", stageChangedAt: iso(NOW - DAY) }),
    card("late-new", { dueAt: iso(NOW - HOUR) }),
    card("late-old", { dueAt: iso(NOW - 2 * DAY) }),
    card("fine"),
  ], NOW);
  assert.deepEqual(alerts.map((alert) => alert.card.id), ["late-old", "late-new", "hold"]);
});

test("workshops: only those holding open cards, late first, then by open cards", () => {
  const list = busyWorkshops([
    workshop("idle"),
    workshop("busy", { openCards: 4 }),
    workshop("late", { openCards: 1, pastDueCards: 1 }),
    workshop("some", { openCards: 2 }),
  ]);
  assert.deepEqual(list.map((item) => item.id), ["late", "busy", "some"]);
});

test("nav counts: open cards and distinct workshops with a past-due card", () => {
  const counts = navCardCounts([
    card("1", { centerId: "c1", dueAt: iso(NOW - DAY) }),
    card("2", { centerId: "c1", dueAt: iso(NOW - DAY) }),
    card("3", { centerId: "c2" }),
    card("4", { centerId: null, dueAt: iso(NOW - DAY) }),
    card("5", { stage: "closed", centerId: "c3", dueAt: iso(NOW - DAY) }),
  ], NOW);
  assert.deepEqual(counts, { openCards: 4, lateWorkshops: 1 });
});
