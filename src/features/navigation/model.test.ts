import { test } from "node:test";
import assert from "node:assert/strict";
import { badgesOf, badgeText, lateFleetCounts, navBadgeKeys, sumCounts } from "./model";

test("each role counts only the badges its sidebar shows", () => {
  assert.deepEqual(navBadgeKeys("admin"), ["support", "accountRequests", "onTheRoad", "evaluationRequests"]);
  assert.deepEqual(navBadgeKeys("developer"), ["support", "accountRequests", "systemEvents"], "Users, Support and the system's own notifications; nothing about vehicles");
  assert.deepEqual(navBadgeKeys("followup"), ["support", "onTheRoad", "vehiclesNeedingAction", "lateWorkshops", "pendingReviews"]);
  assert.deepEqual(navBadgeKeys("supervisor"), ["support", "openCards", "lateWorkshops", "newTasks"]);
  assert.deepEqual(navBadgeKeys("worker"), ["support", "newTasks"]);
  assert.deepEqual(navBadgeKeys("driver"), ["support", "newTasks"]);
  assert.deepEqual(navBadgeKeys(null), [], "no role, no counts");
});

test("only reviewers count account requests and pending reviews", () => {
  for (const role of ["followup", "supervisor", "worker", "driver"] as const) assert.ok(!navBadgeKeys(role).includes("accountRequests"), role);
  for (const role of ["admin", "developer", "supervisor", "worker", "driver"] as const) assert.ok(!navBadgeKeys(role).includes("pendingReviews"), role);
  for (const role of ["supervisor", "worker", "driver", "developer"] as const) assert.ok(!navBadgeKeys(role).includes("onTheRoad"), role);
});

test("badge text: hidden at zero, compact above 99", () => {
  assert.equal(badgeText(0), null);
  assert.equal(badgeText(null), null);
  assert.equal(badgeText(undefined), null);
  assert.equal(badgeText(-1), null);
  assert.equal(badgeText(1), "1");
  assert.equal(badgeText(99), "99");
  assert.equal(badgeText(100), "99+");
});

test("a vehicle or workshop counts once, inactive workshops are never late", () => {
  const counts = lateFleetCounts(
    [
      { vehicleId: "v1", centerId: "c1" },
      { vehicleId: "v2", centerId: "c1" },
      { vehicleId: "v3", centerId: "c-inactive" },
      { vehicleId: "v4", centerId: null },
    ],
    ["v1", "v5"],
    new Set(["c1"]),
  );
  assert.equal(counts.vehiclesNeedingAction, 5, "v1 is both late and flagged: counted once");
  assert.equal(counts.lateWorkshops, 1);
  assert.deepEqual(lateFleetCounts([], [], new Set()), { vehiclesNeedingAction: 0, lateWorkshops: 0 });
});

test("per-branch counts add up; a failed load stays unknown", () => {
  assert.equal(sumCounts(new Map([["b1", 2], ["b2", 3]])), 5);
  assert.equal(sumCounts(new Map()), 0);
  assert.equal(sumCounts(null), null);
});

test("a change counts again only the badges it can move", () => {
  const signal = (area: string) => ({ area, id: "1", wide: true, refs: null, branch: null, chat: null }) as NonNullable<Parameters<typeof badgesOf>[1]>[number];
  assert.deepEqual(badgesOf("supervisor", [signal("fleet")]), ["openCards", "lateWorkshops"]);
  assert.deepEqual(badgesOf("admin", [signal("fleet")]), [], "no such badge in its sidebar");
  assert.deepEqual(badgesOf("admin", [signal("appeals")]), ["evaluationRequests"]);
  assert.deepEqual(badgesOf("worker", [signal("appeals")]), [], "only the Admin decides requests");
  assert.deepEqual(badgesOf("admin", null), navBadgeKeys("admin"));
});
