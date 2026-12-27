import { test } from "node:test";
import assert from "node:assert/strict";
import { ANNOUNCEMENT_BODY_MAX, ANNOUNCEMENT_ROLES, ANNOUNCEMENT_TITLE_MAX, audienceSize, isWholeSystem, parseAnnouncement } from "./announcements";
import { isCritical, type FeedItem } from "./model";

const valid = { requestId: "3F2504E0-4F89-41D3-9A0C-0305E82C3301", title: "  اجتماع   غدًا ", body: "الساعة 9\r\nفي الفرع", priority: "normal", roles: ["driver", "worker", "driver"] };

test("an announcement is tidied: one-line title, kept line breaks, each role once", () => {
  assert.deepEqual(parseAnnouncement(valid), { ok: true, value: { requestId: valid.requestId.toLowerCase(), title: "اجتماع غدًا", body: "الساعة 9\nفي الفرع", priority: "normal", roles: ["worker", "driver"] } });
  const empty = parseAnnouncement({ ...valid, body: "  " });
  assert.equal(empty.ok && empty.value.body, null);
});

test("an announcement needs a title, an audience and known values", () => {
  const error = (change: object) => { const result = parseAnnouncement({ ...valid, ...change }); return result.ok ? null : result.error; };
  assert.equal(error({ title: " \n " }), "title");
  assert.equal(error({ title: "x".repeat(ANNOUNCEMENT_TITLE_MAX + 1) }), "title");
  assert.equal(error({ title: "x".repeat(ANNOUNCEMENT_TITLE_MAX) }), null);
  assert.equal(error({ body: "x".repeat(ANNOUNCEMENT_BODY_MAX + 1) }), "body");
  assert.equal(error({ roles: [] }), "audience");
  assert.equal(error({ roles: "all" }), "audience");
  assert.equal(error({ roles: ["worker", "owner"] }), "audience");
  assert.equal(error({ priority: "critical" }), "failed");
  assert.equal(error({ requestId: "1" }), "failed");
  assert.equal(parseAnnouncement(null).ok, false);
});

test("the whole system is every role but the Developer, who has no notifications", () => {
  assert.equal((ANNOUNCEMENT_ROLES as readonly string[]).includes("developer"), false);
  const developer = parseAnnouncement({ ...valid, roles: ["developer"] });
  assert.equal(developer.ok ? null : developer.error, "audience");
  assert.equal(isWholeSystem(ANNOUNCEMENT_ROLES), true);
  assert.equal(isWholeSystem(ANNOUNCEMENT_ROLES.slice(1)), false);
});

test("the audience size adds the chosen roles, and is unknown without counts", () => {
  const counts = { admin: 1, followup: 2, supervisor: 3, worker: 4, driver: 5, carwash: 6, applications: 7 };
  assert.equal(audienceSize(["worker", "driver"], counts), 9);
  assert.equal(audienceSize(ANNOUNCEMENT_ROLES, counts), 28);
  assert.equal(audienceSize(["worker"], null), null);
});

test("an urgent announcement is not a critical alarm that repeats", () => {
  const item: FeedItem = { id: "n:3f2504e0-4f89-41d3-9a0c-0305e82c3301", source: "direct", category: "announcement", priority: "urgent", occurredAt: "2026-12-27T10:00:00.000Z", read: false, title: "x", body: null, entityType: null, entityId: null };
  assert.equal(isCritical(item), false);
});
