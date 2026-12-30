import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldNavigation, fieldPanels } from "./dashboard";
import { toInternalPath } from "../auth/clean-routes";
import { FIELD_ROLE_KEYS, isFieldRole, ROLE_KEYS } from "../../lib/roles";

test("field roles: exactly Worker, Driver and Car Wash (2026-12-19)", () => {
  assert.deepEqual([...FIELD_ROLE_KEYS], ["worker", "driver", "carwash"]);
  for (const role of ROLE_KEYS) assert.equal(isFieldRole(role), role === "worker" || role === "driver" || role === "carwash", role);
  assert.equal(isFieldRole(null), false);
  assert.equal(isFieldRole(undefined), false);
});

test("field navigation: Worker and Driver get their own sidebar pages", () => {
  // Communications for Worker and Driver: user request 2026-12-17. The car wash directory was removed (2026-12-19).
  // The Worker's trips are on "My work" (user request 2026-12-30).
  assert.deepEqual(fieldNavigation("worker", "worker"), ["dashboard", "work", "excellence", "communications", "notifications", "support"]);
  assert.deepEqual(fieldNavigation("driver", "driver"), ["dashboard", "trips", "communications", "notifications", "support"]);
  // Car Wash (2026-12-19): like the Worker without trips or the excellence board.
  assert.deepEqual(fieldNavigation("carwash", "carwash"), ["dashboard", "work", "communications", "notifications", "support"]);
});

test("field navigation: no role sees another field dashboard or pages it lacks permission for", () => {
  assert.deepEqual(fieldNavigation("driver", "worker"), ["communications", "support"]);
  assert.deepEqual(fieldNavigation("worker", "driver"), ["communications", "support"]);
  assert.deepEqual(fieldNavigation("worker", null), []);
  assert.deepEqual(fieldNavigation("worker", "carwash"), ["work", "communications", "support"]);
  assert.deepEqual(fieldNavigation("carwash", "worker"), ["work", "communications", "support"]);
});

test("field panels: work reports belong to the Worker dashboard, driver trips to the Driver dashboard", () => {
  assert.deepEqual(fieldPanels("worker", "worker"), ["work-reports"]);
  assert.deepEqual(fieldPanels("driver", "driver"), ["driver-trips"]);
  assert.deepEqual(fieldPanels("carwash", "carwash"), ["work-reports"]);
  // Developer sees each dashboard's own panels, never the other role's.
  assert.deepEqual(fieldPanels("worker", "developer"), ["work-reports"]);
  assert.deepEqual(fieldPanels("driver", "developer"), ["driver-trips"]);
  // Viewers without `work:submit` never get it.
  for (const viewer of ["admin", "followup", "supervisor", "driver", null] as const) {
    assert.deepEqual(fieldPanels("worker", viewer), [], String(viewer));
  }
});

test("field routes: role pages resolve to the field tree while support stays shared", () => {
  for (const role of FIELD_ROLE_KEYS) {
    assert.equal(toInternalPath("/", "ar", role), "/ar");
    assert.equal(toInternalPath("/support", "ar", role), "/ar/support");
    assert.equal(toInternalPath("/trips", "ar", role), "/ar/field/trips");
    assert.equal(toInternalPath("/notifications", "ar", role), "/ar/field/notifications");
    assert.equal(toInternalPath("/communications", "ar", role), "/ar/field/communications");
    assert.equal(toInternalPath("/account/profile", "en", role), "/en/account/profile");
    // Other roles' sections still go to their owner, whose server check sends field roles home.
    assert.equal(toInternalPath("/worker-evaluation", "ar", role), "/ar/followup/worker-evaluation");
    assert.equal(toInternalPath("/maintenance-cards", "ar", role), "/ar/supervisor/maintenance-cards");
  }
});
