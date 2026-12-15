import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { feedItemHref } from "./feed-item-href";
import type { FeedItem } from "../../features/notifications/model";

const CARD = "0b6e3c8a-6d1f-4c1e-9a0e-2f9d4c3b2a10";
const BRANCH = "9f006b58-b3f3-4741-83b3-5f15261109ea";
const base = { category: "maintenance", priority: "normal", occurredAt: "2026-12-15T08:00:00.000Z", read: false } as const;

describe("notification destinations", () => {
  it("opens the card of a direct card notification for the roles that have card pages", () => {
    const item: FeedItem = { ...base, id: "n:1", source: "direct", title: "طلب تحديث", body: null, entityType: "maintenance_card", entityId: CARD };
    assert.equal(feedItemHref(item, "supervisor"), `/maintenance-cards/${CARD}`);
    assert.equal(feedItemHref(item, "followup"), `/cards/${CARD}`);
    assert.equal(feedItemHref(item, "admin"), "/");
    assert.equal(feedItemHref(item, "field"), null);
  });

  it("sends assigned-task notifications to the dashboard and general notices nowhere", () => {
    assert.equal(feedItemHref({ ...base, category: "tasks", id: "n:2", source: "direct", title: "مهمة", body: null, entityType: "assigned_task", entityId: CARD }, "field"), "/");
    assert.equal(feedItemHref({ ...base, id: "n:3", source: "direct", title: "تنبيه", body: null }, "field"), null);
  });

  it("opens an Admin's task alert on the branch page that exists (no /branches/{id} route)", () => {
    const item: FeedItem = { ...base, category: "tasks", id: "a:x", source: "task", taskId: CARD, branchId: BRANCH, alert: "started", description: "d", person: null, dueAt: null, mine: false };
    assert.equal(feedItemHref(item, "admin"), `/branches?branch=${BRANCH}`);
    assert.equal(feedItemHref({ ...item, mine: true }, "field"), "/");
  });
});
