import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { feedItemHref } from "./feed-item-href";
import type { FeedItem } from "../../features/notifications/model";

const CARD = "0b6e3c8a-6d1f-4c1e-9a0e-2f9d4c3b2a10";
const BRANCH = "9f006b58-b3f3-4741-83b3-5f15261109ea";
const TASK = "4b0f1a62-7c1d-4d8e-a5b2-1c3d5e7f9a0b";
const TRIP = "6c2e4a81-3b5d-4f7a-9c1e-2d4f6a8b0c1d";
const DRIVER = "8e1a3c5b-7d9f-4b2a-8c4e-6f8a0b2c4d6e";
const base = { category: "maintenance", priority: "normal", occurredAt: "2026-12-15T08:00:00.000Z", read: false } as const;

// Every item opens the exact record it is about, never a general list (user request 2026-12-17).
describe("notification destinations", () => {
  it("opens nothing for an Admin's announcement, whatever its title says: it is read where it is listed", () => {
    const item: FeedItem = { ...base, category: "announcement", id: "n:1", source: "direct", title: "recovery:request", body: null, entityType: null, entityId: null };
    for (const section of ["admin", "followup", "applications", "supervisor", "field"] as const) assert.equal(feedItemHref(item, section), null);
  });

  it("opens the exact card of a card notification, Admin included (read-only card page)", () => {
    const item: FeedItem = { ...base, id: "n:1", source: "direct", title: "طلب تحديث", body: null, entityType: "maintenance_card", entityId: CARD };
    assert.equal(feedItemHref(item, "supervisor"), `/maintenance-cards/${CARD}`);
    assert.equal(feedItemHref(item, "followup"), `/cards/${CARD}`);
    assert.equal(feedItemHref(item, "admin"), `/cards/${CARD}`);
    assert.equal(feedItemHref(item, "field"), null);
    const extension: FeedItem = { ...base, id: `x:${CARD}:p`, source: "extension", requestId: CARD, cardId: CARD, number: 1, vehicle: null, state: "pending", requestedDueAt: base.occurredAt, requester: "س", mine: false };
    assert.equal(feedItemHref(extension, "admin"), `/cards/${CARD}`);
  });

  it("opens the exact assigned task, highlighted on the assignee's dashboard; general notices nowhere", () => {
    assert.equal(feedItemHref({ ...base, category: "tasks", id: "n:2", source: "direct", title: "مهمة", body: null, entityType: "assigned_task", entityId: TASK }, "field"), `/?task=${TASK}`);
    assert.equal(feedItemHref({ ...base, id: "n:3", source: "direct", title: "تنبيه", body: null }, "field"), null);
  });

  it("opens a fault report on the Supervisor's maintenance cards page (2026-12-22)", () => {
    const fault: FeedItem = { ...base, id: "n:4", source: "direct", title: "1234 ا ب ج", body: "صوت في الفرامل", entityType: "vehicle_fault", entityId: CARD };
    assert.equal(feedItemHref(fault, "supervisor"), `/maintenance-cards?fault=${CARD}`);
    assert.equal(feedItemHref(fault, "admin"), null);
  });

  it("opens a hold request on the decider's dashboard, and the decision on the Worker's task (2026-12-20)", () => {
    const hold: FeedItem = { ...base, category: "approvals", id: `h:${CARD}:p`, source: "hold", holdId: CARD, reportId: TASK, state: "pending", worker: "س", task: null, vehicle: null, mine: false };
    assert.equal(feedItemHref(hold, "admin"), `/?hold=${CARD}`);
    assert.equal(feedItemHref(hold, "followup"), `/?hold=${CARD}`);
    assert.equal(feedItemHref({ ...hold, state: "approved", mine: true }, "field"), `/?work=${TASK}`);
    // Appeals (2026-12-22): the open one on the Admin's Re-evaluation requests page; the decision on the Worker's task.
    const appeal: FeedItem = { ...base, category: "approvals", id: `p:${CARD}:o`, source: "appeal", appealId: CARD, reportId: TASK, state: "open", worker: "س", task: null, vehicle: null, mine: false };
    assert.equal(feedItemHref(appeal, "admin"), `/excellence?tab=requests&appeal=${CARD}`);
    assert.equal(feedItemHref({ ...appeal, state: "kept", mine: true }, "field"), `/?work=${TASK}`);
  });

  it("opens a task alert on the branch page for the Admin who assigned it, on the card for a supervisor's driver task", () => {
    const item: FeedItem = { ...base, category: "tasks", id: "a:x", source: "task", taskId: TASK, branchId: BRANCH, alert: "started", description: "d", person: null, dueAt: null, mine: false };
    assert.equal(feedItemHref(item, "admin"), `/branches?branch=${BRANCH}&task=${TASK}`);
    assert.equal(feedItemHref({ ...item, cardId: CARD }, "supervisor"), `/maintenance-cards/${CARD}?task=${TASK}`);
    assert.equal(feedItemHref({ ...item, mine: true }, "field"), `/?task=${TASK}`);
  });

  it("opens a trip on the traveler's tracking page: live while under way, the trip in their history once ended", () => {
    const trip: FeedItem = { ...base, category: "trips", id: `r:${TRIP}`, source: "trip", tripId: TRIP, vehicle: null, driver: null, branch: null, destination: null, vehicleState: null, driverId: DRIVER, ended: false };
    assert.equal(feedItemHref(trip, "followup"), `/trips/${DRIVER}`);
    assert.equal(feedItemHref({ ...trip, ended: true }, "admin"), `/trips/${DRIVER}/history?trip=${TRIP}`);
    const road: FeedItem = { ...base, category: "trips", id: `d:${TRIP}:1`, source: "delay", delayId: TRIP, kind: "road", type: "overspeed", level: 1, paused: false, cardId: null, number: null, tripId: TRIP, vehicle: null, branch: null, reason: null, responsible: null, mine: false, responsibleId: DRIVER };
    assert.equal(feedItemHref(road, "followup"), `/trips/${DRIVER}`);
    // The traveler's own incident: their own Trips page, where the trip under way is.
    assert.equal(feedItemHref({ ...road, mine: true }, "supervisor"), "/trips");
  });
});

describe("bank account notifications (2026-12-22)", () => {
  const ENTRY = "1d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  it("open the exact entry: the supervisor's account page, the Admin's supervisor accounts", () => {
    const item: FeedItem = { ...base, category: "finance", priority: "urgent", id: "n:9", source: "direct", title: "wallet:in", body: null, entityType: "wallet_entry", entityId: ENTRY };
    assert.equal(feedItemHref(item, "supervisor"), `/bank-account?entry=${ENTRY}`);
    assert.equal(feedItemHref(item, "admin"), `/vault?tab=accounts&entry=${ENTRY}`);
    assert.equal(feedItemHref(item, "followup"), null);
  });
});

describe("periodic service reminders (2026-12-29)", () => {
  it("open that vehicle in the supervisor's periodic service list", () => {
    const VEHICLE = "2d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const item: FeedItem = { ...base, category: "maintenance", priority: "urgent", id: "n:10", source: "direct", title: "service:due", body: '{"plate":"1234","km":200}', entityType: "vehicle", entityId: VEHICLE };
    assert.equal(feedItemHref(item, "supervisor"), `/maintenance-cards?service=${VEHICLE}`);
    assert.equal(feedItemHref(item, "admin"), null);
  });
});
