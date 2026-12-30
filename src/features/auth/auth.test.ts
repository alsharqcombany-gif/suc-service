import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DASHBOARD_KEYS, ROLE_KEYS, SYSTEM_ROLES } from "../../lib/roles";
import { applySessionCookiePolicy, shouldPersistSession } from "../../lib/supabase/cookie-policy";
import { isPrivilegedSupabaseKey, SupabaseConfigError, validateSupabasePublicEnv } from "../../lib/supabase/env";
import { mapAuthError, validateEmail, validateNewPassword } from "./errors";
import {
  accessibleDashboards,
  dashboardPermission,
  DEVELOPER_PERMISSIONS,
  DEVELOPER_READ_ONLY_PERMISSIONS,
  mayWrite,
  hasPermission,
  PERMISSIONS,
  permissionsForRole,
  monitorsTraveler,
  travelerRolesFor,
  resolveEffectiveRole,
  resolveRoleFromAppMetadata,
  ROLE_PERMISSIONS,
} from "./permissions";
import { getRoleHomePath, getSupportPath, loginPath, safeNextPath } from "./routes";
import { isPublicPath, isSignedOutPage, localeFromAcceptLanguage, needsCleanRedirect, resolveLocale, toCleanPath, toInternalPath } from "./clean-routes";
import { ageFromBirthDate, birthDateRange, profileFieldError, parseAccountProfile, readAccountProfile } from "./profile";
import { birthDateChoices, withBirthDatePart, type BirthDatePart } from "./birth-date";

function fakeJwt(payload: object): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("roles and permissions", () => {
  it("defines exactly the approved roles, each with a permission set", () => {
    assert.deepEqual(SYSTEM_ROLES, ["Admin", "Follow-up Department", "Maintenance Supervisor", "Worker", "Driver", "Car Wash", "Applications Department", "Developer"]);
    assert.deepEqual([...DASHBOARD_KEYS], ["admin", "followup", "supervisor", "worker", "driver", "carwash", "applications"]);
    assert.deepEqual(Object.keys(ROLE_PERMISSIONS).sort(), [...ROLE_KEYS].sort());
    for (const permissions of Object.values(ROLE_PERMISSIONS)) {
      for (const permission of permissions) assert.ok(PERMISSIONS.includes(permission));
    }
  });

  it("limits every business role to its own dashboard (existing five roles unchanged)", () => {
    assert.deepEqual(ROLE_PERMISSIONS.admin, ["dashboard:admin", "accounts:review", "accounts:view-as", "branches:manage", "communications:manage", "tracking:manage", "tracking:geofences", "trips:monitor-drivers", "trips:monitor-staff", "support:use", "reports:view", "reports:financial", "notifications:operational", "evaluations:manage", "tasks:assign", "vault:manage", "saved:use", "maintenance:extension-decide", "maintenance:extension-override", "delays:settings", "fault-types:manage", "work:hold-decide", "wallet:review", "appeals:decide", "accounts:manage", "excellence:view-all", "announcements:send"]);
    // 2026-12-22: supervisor bank account review + read-only branch inventory (user request); appeals (M3).
    for (const role of DASHBOARD_KEYS) {
      assert.deepEqual(accessibleDashboards(role), [role]);
      for (const other of DASHBOARD_KEYS) {
        assert.equal(hasPermission(role, dashboardPermission(other)), role === other, `${role} → ${other}`);
      }
    }
  });

  it("lets only the Admin send announcements (2026-12-27)", () => {
    for (const role of ROLE_KEYS) assert.equal(hasPermission(role, "announcements:send"), role === "admin", role);
  });

  it("lets Workers appeal and only the Admin decide appeals; the Developer gets neither (M3, 2026-12-22)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "appeals:submit"), role === "worker", role);
      assert.equal(hasPermission(role, "appeals:decide"), role === "admin", role);
    }
  });

  it("limits driver transport assignment to Maintenance Supervisor (2026-12-10; not the Developer since 2026-12-26)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "tasks:assign-transport"), role === "supervisor", role);
    }
  });

  it("grants Communications to every role, Worker and Driver included (2026-12-17)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "communications:manage"), true, role);
    }
  });

  it("limits field tracking reports and maintenance photos to Maintenance Supervisor (and Developer)", () => {
    for (const role of ROLE_KEYS) {
      const allowed = role === "supervisor" || role === "developer";
      // Workers (2026-12-09) and Drivers (2026-12-10) report their location for their own trips.
      assert.equal(hasPermission(role, "tracking:report"), allowed || role === "worker" || role === "driver", role);
      assert.equal(hasPermission(role, "maintenance-photos:upload"), role === "supervisor", role);
      // The Trips area: Admin, Follow-up and, since 2026-12-22, the Applications Department (Drivers only).
      assert.equal(hasPermission(role, "tracking:manage"), ["admin", "followup", "applications", "developer"].includes(role), role);
      assert.equal(hasPermission(role, "tracking:geofences"), ["admin", "followup", "developer"].includes(role), role);
      assert.equal(hasPermission(role, "trips:own"), ["supervisor", "worker", "driver", "developer"].includes(role), role);
    }
  });

  it("limits evaluation cards to Admin and the excellence dashboard to Workers (2026-12-09)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "evaluations:manage"), role === "admin" || role === "developer", role);
      assert.equal(hasPermission(role, "excellence:view"), role === "worker" || role === "developer", role);
      // Every branch (user request 2026-12-23); not given to the Developer without the user's approval.
      assert.equal(hasPermission(role, "excellence:view-all"), role === "admin", role);
    }
    assert.equal(toInternalPath("/excellence", "ar", "admin"), "/ar/admin/excellence");
    assert.equal(toInternalPath("/excellence", "ar", "worker"), "/ar/field/excellence");
  });

  it("lets only Admin assign tasks and Supervisor, Worker, and Driver receive them (2026-12-09)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "tasks:assign"), role === "admin" || role === "developer", role);
      assert.equal(hasPermission(role, "tasks:assigned"), ["supervisor", "worker", "driver", "developer"].includes(role), role);
    }
  });

  it("gives Follow-up read-only fleet monitoring, bookmarks, and work review (2026-12-07)", () => {
    for (const role of ROLE_KEYS) {
      const followup = role === "followup" || role === "developer";
      assert.equal(hasPermission(role, "fleet:view"), role === "followup", role);
      // Admin bookmarks vehicles from the branch page (user decision 2026-12-13).
      assert.equal(hasPermission(role, "saved:use"), role === "followup" || role === "admin", role);
      assert.equal(hasPermission(role, "work:review"), followup, role);
      // Trip-start alerts (2026-12-17): the monitoring department.
      // Applications (2026-12-22) hears its Drivers' trip starts; each department its own travelers (`travelerRolesFor`).
      assert.equal(hasPermission(role, "trips:start-alerts"), role === "followup" || role === "applications", role);
      assert.equal(hasPermission(role, "work:submit"), role === "worker" || role === "carwash" || role === "developer", role);
      assert.equal(hasPermission(role, "notifications:operational"), ["admin", "followup", "applications"].includes(role), role);
      assert.equal(hasPermission(role, "notifications:own"), ["supervisor", "worker", "driver", "carwash"].includes(role), role);
      // Follow-up never edits cards or workshops and never sees money.
      if (role === "followup") {
        for (const permission of ["maintenance:manage", "workshops:manage", "reports:financial", "accounts:review"] as const) assert.equal(hasPermission(role, permission), false, permission);
      }
    }
  });

  it("gives every role its own technical support, and the support desk to Admin and Developer only", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "support:use"), true, role);
      assert.equal(hasPermission(role, "support:manage"), role === "developer", role);
    }
    assert.equal(hasPermission(null, "support:use"), false);
  });

  it("gives Developer an explicit list without notifications or vehicles (2026-12-22, 2026-12-26)", () => {
    assert.deepEqual([...permissionsForRole("developer")], [
      "dashboard:worker", "dashboard:driver", "dashboard:carwash", "dashboard:applications",
      "accounts:review", "accounts:view-as", "communications:manage", "tracking:report", "tracking:manage", "tracking:geofences",
      "trips:monitor-drivers", "trips:monitor-staff", "drivers:view", "support:use", "support:manage", "trips:own", "work:submit",
      "work:review", "evaluations:manage", "excellence:view", "tasks:assign", "tasks:assigned", "vault:manage", "work:hold-decide",
      "trips:close", "wallet:own", "wallet:review", "inventory:manage",
    ]);
    // User decision 2026-12-26: no notifications; nothing about vehicles in maintenance, delayed vehicles or their status.
    for (const permission of ["notifications:operational", "notifications:own", "trips:start-alerts", "maintenance:manage", "workshops:manage",
      "maintenance-photos:upload", "fleet:view", "maintenance:request-update", "maintenance:extension-decide", "maintenance:extension-override",
      "delays:settings", "fault-types:manage", "tasks:assign-transport", "saved:use", "branches:manage", "reports:view", "reports:financial",
      "dashboard:admin", "dashboard:followup", "dashboard:supervisor"] as const) assert.equal(hasPermission("developer", permission), false, permission);
    // No duplicates, nothing unknown; a permission added later is not granted automatically.
    assert.equal(new Set(DEVELOPER_PERMISSIONS).size, DEVELOPER_PERMISSIONS.length);
    for (const permission of DEVELOPER_PERMISSIONS) assert.ok(PERMISSIONS.includes(permission), permission);
    assert.deepEqual(accessibleDashboards("developer"), ["worker", "driver", "carwash", "applications"]);
  });

  it("keeps the Developer's field permissions read-only: it holds them but may not write (R2, 2026-12-22)", () => {
    for (const permission of DEVELOPER_READ_ONLY_PERMISSIONS) {
      assert.equal(hasPermission("developer", permission), true, permission);
      assert.equal(mayWrite("developer", permission), false, permission);
    }
    // The roles that own these field operations still perform them.
    assert.equal(mayWrite("supervisor", "maintenance:manage"), true);
    assert.equal(mayWrite("worker", "work:submit"), true);
    assert.equal(mayWrite("driver", "trips:own"), true);
    // Everything else the Developer holds stays writable (monitoring, support, Admin-level, money, reviews).
    for (const permission of ["tracking:manage", "tracking:geofences", "trips:close", "support:manage", "vault:manage", "wallet:review", "work:review", "evaluations:manage", "work:hold-decide", "tasks:assign"] as const) {
      assert.equal(mayWrite("developer", permission), true, permission);
    }
    assert.equal(mayWrite("admin", "maintenance:manage"), false, "no permission, no write");
  });

  it("splits trip monitoring: Drivers to the Applications Department, the other travelers to Follow-up (2026-12-22)", () => {
    assert.deepEqual([...permissionsForRole("applications")], ["dashboard:applications", "communications:manage", "support:use", "tracking:manage", "trips:monitor-drivers", "trips:start-alerts", "trips:close", "notifications:operational", "drivers:view"]);
    assert.deepEqual([...travelerRolesFor("applications")], ["driver"]);
    assert.deepEqual([...travelerRolesFor("followup")], ["supervisor", "worker"]);
    assert.deepEqual([...travelerRolesFor("admin")], ["driver", "supervisor", "worker"]);
    assert.deepEqual([...travelerRolesFor("developer")], ["driver", "supervisor", "worker"]);
    for (const role of ["supervisor", "worker", "driver", "carwash"] as const) assert.deepEqual([...travelerRolesFor(role)], [], role);
    assert.deepEqual([...travelerRolesFor(null)], []);
    assert.equal(monitorsTraveler(travelerRolesFor("followup"), "driver"), false);
    assert.equal(monitorsTraveler(travelerRolesFor("applications"), "worker"), false);
    assert.equal(monitorsTraveler(travelerRolesFor("applications"), null), false);
    // Follow-up keeps everything else it had; Applications gets no fleet, money, review, or maintenance power.
    for (const permission of ["fleet:view", "work:review", "maintenance:request-update", "maintenance:extension-decide", "saved:use", "work:hold-decide", "tracking:geofences"] as const) {
      assert.equal(hasPermission("followup", permission), true, permission);
      assert.equal(hasPermission("applications", permission), false, permission);
    }
    for (const permission of ["drivers:view", "trips:monitor-drivers"] as const) assert.equal(hasPermission("followup", permission), false, permission);
    for (const permission of ["reports:view", "reports:financial", "maintenance:manage", "tasks:assign", "accounts:review", "accounts:view-as", "tracking:report", "trips:own"] as const) {
      assert.equal(hasPermission("applications", permission), false, permission);
    }
  });

  it("gives Car Wash wash tasks without trips, tracking, excellence or assigned tasks (user decision 2026-12-19)", () => {
    assert.deepEqual([...permissionsForRole("carwash")], ["dashboard:carwash", "support:use", "work:submit", "notifications:own", "communications:manage"]);
    for (const permission of ["trips:own", "tracking:report", "excellence:view", "tasks:assigned", "work:review", "evaluations:manage"] as const) {
      assert.equal(hasPermission("carwash", permission), false, permission);
    }
  });

  it("lets Admin and Follow-up decide hold requests, and only Follow-up close trips (2026-12-20)", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "work:hold-decide"), ["admin", "followup", "developer"].includes(role), role);
      // Each monitoring department closes its own travelers' long trips (Applications: Drivers, 2026-12-22).
      assert.equal(hasPermission(role, "trips:close"), role === "followup" || role === "applications" || role === "developer", role);
    }
  });

  it("honors the Developer role only for the designated account", () => {
    const designated = "Dev@Example.com";
    const developer = { email: "dev@example.com", app_metadata: { role: "developer" } };
    assert.equal(resolveEffectiveRole(developer, designated), "developer");
    assert.equal(resolveEffectiveRole({ ...developer, email: " DEV@example.com " }, designated), "developer");
    assert.equal(resolveEffectiveRole({ ...developer, app_metadata: { role: "Developer" } }, designated), "developer");
    // A second account carrying the role (e.g. a promoted Admin) gets nothing.
    assert.equal(resolveEffectiveRole({ email: "ali@example.com", app_metadata: { role: "developer" } }, designated), null);
    // No designated email configured → the role is disabled (fail closed).
    for (const missing of [undefined, null, "", "   "]) assert.equal(resolveEffectiveRole(developer, missing), null);
    assert.equal(resolveEffectiveRole({ app_metadata: { role: "developer" } }, designated), null);
    // user_metadata is user-editable and never grants a role.
    assert.equal(resolveEffectiveRole({ email: "dev@example.com", app_metadata: {}, user_metadata: { role: "developer" } } as never, designated), null);
    // Other roles are unaffected, even on the designated email.
    assert.equal(resolveEffectiveRole({ email: "ali@example.com", app_metadata: { role: "admin" } }, designated), "admin");
    assert.equal(resolveEffectiveRole({ email: "dev@example.com", app_metadata: { role: "admin" } }, designated), "admin");
  });

  it("grants nothing without a role", () => {
    assert.deepEqual(permissionsForRole(null), []);
    assert.equal(hasPermission(null, "dashboard:admin"), false);
    assert.deepEqual(accessibleDashboards(null), []);
  });

  it("reads the role only from a valid app_metadata.role value", () => {
    assert.equal(resolveRoleFromAppMetadata({ role: "admin" }), "admin");
    assert.equal(resolveRoleFromAppMetadata({ role: "Maintenance Supervisor" }), "supervisor");
    assert.equal(resolveRoleFromAppMetadata({ role: "superuser" }), null);
    assert.equal(resolveRoleFromAppMetadata({ role: "ADMIN" }), null);
    assert.equal(resolveRoleFromAppMetadata({ role: ["admin"] }), null);
    assert.equal(resolveRoleFromAppMetadata({}), null);
    assert.equal(resolveRoleFromAppMetadata(null), null);
    assert.equal(resolveRoleFromAppMetadata("admin"), null);
  });
});

describe("routes", () => {
  it("rejects open redirects and accepts same-origin page paths as clean URLs", () => {
    assert.equal(safeNextPath("/trips?x=1"), "/trips?x=1");
    assert.equal(safeNextPath("/"), "/");
    // Legacy localized paths are converted to clean ones.
    assert.equal(safeNextPath("/en/roles/worker"), "/");
    assert.equal(safeNextPath("/ar?tab=1"), "/?tab=1");
    assert.equal(safeNextPath("/ar/followup/vehicles/1"), "/vehicles/1");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "/%5Cevil", "evil", "", null, 42, "/en/\nset-cookie", "/" + "a".repeat(600), "/api/work-reports", "/_next/static/x", "/auth/confirm?next=/"]) {
      assert.equal(safeNextPath(bad), null, String(bad));
    }
  });

  it("treats only sign-in and password pages as public", () => {
    for (const path of ["/start", "/login", "/forgot-password", "/reset-password", "/register", "/register/pending", "/terms"]) {
      assert.equal(isPublicPath(path), true, path);
    }
    for (const path of ["/", "/dashboards/admin", "/login/extra", "/roles/login", "/account", "/account/profile", "/account/settings", "/registration-requests", "/register/verify", "/trips"]) {
      assert.equal(isPublicPath(path), false, path);
    }
  });

  it("builds clean home, support, and login paths", () => {
    for (const role of ["admin", "followup", "supervisor", "worker", "driver", "developer"] as const) {
      assert.equal(getRoleHomePath("en", role), "/");
    }
    assert.equal(getSupportPath("ar", "followup", "t 1"), "/support?ticket=t%201");
    assert.equal(loginPath("en", { next: "/trips", error: undefined }), "/login?next=%2Ftrips");
  });
});

describe("clean routes", () => {
  it("renders every role's dashboard from the single `/` entry point", () => {
    for (const role of ["admin", "followup", "supervisor", "worker", "driver", "developer", null] as const) {
      assert.equal(toInternalPath("/", "ar", role), "/ar");
    }
  });

  it("maps clean section paths to the role's own pages", () => {
    assert.equal(toInternalPath("/trips", "ar", "admin"), "/ar/admin/trips");
    assert.equal(toInternalPath("/trips", "en", "followup"), "/en/followup/trips");
    assert.equal(toInternalPath("/trips", "ar", "supervisor"), "/ar/supervisor/trips");
    assert.equal(toInternalPath("/trips/abc/history", "ar", "followup"), "/ar/followup/trips/abc/history");
    assert.equal(toInternalPath("/cards/abc", "ar", "followup"), "/ar/followup/cards/abc");
    assert.equal(toInternalPath("/maintenance-cards/abc", "ar", "supervisor"), "/ar/supervisor/maintenance-cards/abc");
    // Shared pages.
    assert.equal(toInternalPath("/notifications", "ar", "admin"), "/ar/notifications");
    assert.equal(toInternalPath("/notifications", "ar", "followup"), "/ar/followup/notifications");
    assert.equal(toInternalPath("/notifications", "ar", "supervisor"), "/ar/supervisor/notifications");
    assert.equal(toInternalPath("/support", "ar", "worker"), "/ar/support");
    assert.equal(toInternalPath("/support", "ar", "driver"), "/ar/support");
    assert.equal(toInternalPath("/support", "ar", "followup"), "/ar/followup/support");
    assert.equal(toInternalPath("/account/profile", "hi", "worker"), "/hi/account/profile");
    assert.equal(toInternalPath("/account/settings", "ar", "admin"), "/ar/account/settings");
    assert.equal(toInternalPath("/login", "ur", null), "/ur/login");
  });

  it("serves the Applications Department its own pages, and routes another role's request to the owner (2026-12-22)", () => {
    assert.equal(toInternalPath("/trips", "ar", "applications"), "/ar/applications/trips");
    assert.equal(toInternalPath("/trips/abc/history", "ar", "applications"), "/ar/applications/trips/abc/history");
    assert.equal(toInternalPath("/drivers", "en", "applications"), "/en/applications/drivers");
    assert.equal(toInternalPath("/drivers/abc", "ar", "applications"), "/ar/applications/drivers/abc");
    assert.equal(toInternalPath("/notifications", "ar", "applications"), "/ar/applications/notifications");
    assert.equal(toInternalPath("/support", "ar", "applications"), "/ar/applications/support");
    // Follow-up keeps its own Trips; a Drivers URL reaches the Applications page, whose server check refuses it.
    assert.equal(toInternalPath("/trips", "ar", "followup"), "/ar/followup/trips");
    assert.equal(toInternalPath("/drivers", "ar", "followup"), "/ar/applications/drivers");
    // Follow-up pages are not the Applications Department's.
    assert.equal(toInternalPath("/vehicles", "ar", "applications"), "/ar/followup/vehicles");
    assert.equal(toCleanPath("/ar/applications/drivers", "applications"), "/drivers");
  });

  it("routes the Developer to its console, Admin's pages, and other roles' record pages", () => {
    assert.equal(toInternalPath("/users", "ar", "developer"), "/ar/developer/users");
    assert.equal(toInternalPath("/trips", "ar", "developer"), "/ar/admin/trips");
    assert.equal(toInternalPath("/support", "ar", "developer"), "/ar/admin/support");
    assert.equal(toInternalPath("/notifications", "ar", "developer"), "/ar/developer/notifications", "the system's own (2026-12-28), not the operational ones");
    assert.equal(toInternalPath("/settings", "ar", "developer"), "/ar/developer/settings");
    assert.equal(toInternalPath("/tables/vehicles/record", "ar", "developer"), "/ar/developer/tables/vehicles/record");
    assert.equal(toInternalPath("/account/settings", "ar", "admin"), "/ar/account/settings", "the Admin's own");
    assert.equal(toInternalPath("/vehicles", "ar", "developer"), "/ar/followup/vehicles", "its owner's page, which refuses the Developer");
    assert.equal(toInternalPath("/workshops/x", "ar", "developer"), "/ar/supervisor/workshops/x");
    assert.equal(toInternalPath("/dashboards/followup", "ar", "developer"), "/ar/roles/followup");
  });

  it("sends another role's page to its owner, whose server check redirects the user", () => {
    assert.equal(toInternalPath("/branches", "ar", "followup"), "/ar/admin/branches");
    assert.equal(toInternalPath("/vehicles", "ar", "worker"), "/ar/followup/vehicles");
    assert.equal(toInternalPath("/users", "ar", "admin"), "/ar/developer/users");
    // Field-only pages: the field page redirects a non-field role home instead of a 404.
    assert.equal(toInternalPath("/work", "ar", "admin"), "/ar/field/work");
    assert.equal(toInternalPath("/excellence", "ar", "followup"), "/ar/admin/excellence");
    assert.equal(toInternalPath("/trips", "ar", null), "/ar/admin/trips");
  });

  it("redirects legacy localized and role-prefixed URLs to clean ones", () => {
    for (const path of ["/ar", "/en/", "/ar/roles/followup", "/hi/roles/admin", "/ar/developer", "/admin", "/roles/worker"]) {
      assert.equal(needsCleanRedirect(path), true, path);
      assert.equal(toCleanPath(path, "followup"), "/", path);
    }
    assert.equal(toCleanPath("/ar/followup/vehicles/1", "followup"), "/vehicles/1");
    assert.equal(toCleanPath("/en/admin/trips/1/history", "admin"), "/trips/1/history");
    assert.equal(toCleanPath("/ar/supervisor/maintenance-cards", "supervisor"), "/maintenance-cards");
    assert.equal(toCleanPath("/ar/developer/activity", "developer"), "/activity");
    assert.equal(toCleanPath("/ar/admin/registration-requests", "admin"), "/notifications");
    assert.equal(toCleanPath("/ar/login", null), "/login");
    assert.equal(toCleanPath("/ar/roles/supervisor", "developer"), "/dashboards/supervisor");
    for (const path of ["/", "/trips", "/login", "/dashboards/admin", "/account/profile"]) {
      assert.equal(needsCleanRedirect(path), false, path);
    }
  });

  it("treats sign-in pages, but not password reset, as signed-out only", () => {
    for (const path of ["/start", "/login", "/forgot-password", "/register", "/register/pending"]) assert.equal(isSignedOutPage(path), true, path);
    assert.equal(isSignedOutPage("/terms"), false, "signed-in people may read the terms too");
    for (const path of ["/", "/reset-password", "/account/profile", "/login/extra", "/trips"]) assert.equal(isSignedOutPage(path), false, path);
  });

  it("resolves the language from the saved cookie, then the browser, then Arabic", () => {
    assert.equal(resolveLocale("en", "ar"), "en");
    assert.equal(resolveLocale("xx", "en-US,en;q=0.9"), "en");
    assert.equal(resolveLocale(undefined, "fr-FR, ur;q=0.5, en;q=0.8"), "en");
    assert.equal(resolveLocale(undefined, "fr, de"), "ar");
    assert.equal(resolveLocale(undefined, null), "ar");
    assert.equal(localeFromAcceptLanguage("en;q=0, hi"), "hi");
  });
});

describe("auth errors and validation", () => {
  it("maps provider errors to generic codes", () => {
    assert.equal(mapAuthError({ code: "invalid_credentials", status: 400 }), "invalidCredentials");
    assert.equal(mapAuthError({ code: "user_not_found" }), "invalidCredentials");
    assert.equal(mapAuthError({ code: "email_not_confirmed" }), "emailNotConfirmed");
    assert.equal(mapAuthError({ status: 429 }), "rateLimited");
    assert.equal(mapAuthError({ code: "refresh_token_not_found" }), "sessionExpired");
    assert.equal(mapAuthError({ code: "otp_expired" }), "linkInvalid");
    assert.equal(mapAuthError({ code: "something_new", status: 500 }), "unavailable");
    assert.equal(mapAuthError(null), "unavailable");
  });

  it("validates email and new passwords", () => {
    assert.equal(validateEmail(""), "missingFields");
    assert.equal(validateEmail("not-an-email"), "invalidEmail");
    assert.equal(validateEmail("user@example.com"), null);
    assert.equal(validateNewPassword("", ""), "missingFields");
    assert.equal(validateNewPassword("short", "short"), "passwordTooShort");
    assert.equal(validateNewPassword("longenough1", "different1"), "passwordMismatch");
    assert.equal(validateNewPassword("longenough1", "longenough1"), null);
  });
});

describe("environment safety", () => {
  it("requires the public URL and key", () => {
    assert.throws(() => validateSupabasePublicEnv(undefined, "sb_publishable_x"), SupabaseConfigError);
    assert.throws(() => validateSupabasePublicEnv("https://x.supabase.co", undefined), SupabaseConfigError);
    assert.throws(() => validateSupabasePublicEnv("not a url", "sb_publishable_x"), SupabaseConfigError);
    assert.throws(() => validateSupabasePublicEnv("http://x.supabase.co", "sb_publishable_x"), SupabaseConfigError);
  });

  it("refuses secret and service-role keys in the public variable", () => {
    assert.equal(isPrivilegedSupabaseKey("sb_secret_abc"), true);
    assert.equal(isPrivilegedSupabaseKey(fakeJwt({ role: "service_role" })), true);
    assert.equal(isPrivilegedSupabaseKey(fakeJwt({ role: "anon" })), false);
    assert.equal(isPrivilegedSupabaseKey("sb_publishable_abc"), false);
    assert.throws(() => validateSupabasePublicEnv("https://x.supabase.co", "sb_secret_abc"), /secret or service-role/);
    assert.deepEqual(validateSupabasePublicEnv("https://x.supabase.co/", "sb_publishable_abc"), {
      url: "https://x.supabase.co",
      publishableKey: "sb_publishable_abc",
    });
  });
});

describe("session cookie policy", () => {
  it("keeps persistent cookies when remembered and strips lifetime otherwise", () => {
    const options = { path: "/", maxAge: 100, sameSite: "lax" as const };
    assert.equal(shouldPersistSession(undefined), true);
    assert.equal(shouldPersistSession("1"), true);
    assert.equal(shouldPersistSession("0"), false);
    assert.deepEqual(applySessionCookiePolicy(options, true), options);
    assert.deepEqual(applySessionCookiePolicy(options, false), { path: "/", sameSite: "lax" });
    // Deletions must still expire the cookie.
    assert.deepEqual(applySessionCookiePolicy({ path: "/", maxAge: 0 }, false), { path: "/", maxAge: 0 });
  });
});

describe("account profile age", () => {
  const base = { phone: "+966 50 123 4567", nationality: "SA", address: "حي النخيل", city: "الرياض", branch: "فرع الرياض", shift: "صباحي", idNumber: "2123456789" };
  const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  it("accepts birth dates of 18 through 70 inclusive and keeps the date with the age", () => {
    const { min, max } = birthDateRange();
    for (const [birthDate, age] of [[min, 70], [max, 18]] as const) {
      const parsed = parseAccountProfile({ ...base, birthDate }, "worker");
      assert.ok("profile" in parsed, birthDate);
      assert.equal(parsed.profile.age, age);
      assert.equal(parsed.profile.birthDate, birthDate);
    }
  });
  it("refuses birth dates outside 18–70 and anything that is not a real date", () => {
    const { min, max } = birthDateRange();
    for (const birthDate of [dayAfter(min, -1), dayAfter(max, 1), "2999-01-01", "1990-02-30", "1990-13-01", "1990-1-1", "01/01/1990", "30", "abc"]) {
      assert.deepEqual(parseAccountProfile({ ...base, birthDate }, "worker"), { error: "invalidAge" }, birthDate);
    }
    assert.deepEqual(parseAccountProfile({ ...base, birthDate: " " }, "worker"), { error: "missingFields" });
  });
  it("counts full years, up to the birthday itself", () => {
    assert.equal(ageFromBirthDate("1996-12-26", "2026-12-26"), 30);
    assert.equal(ageFromBirthDate("1996-12-27", "2026-12-26"), 29);
    assert.equal(ageFromBirthDate("2008-02-29", "2026-02-28"), 17);
    assert.equal(ageFromBirthDate("2008-02-29", "2026-03-01"), 18);
  });
  it("offers a calendar range that matches the rule, also around 29 February", () => {
    for (const today of ["2026-12-26", "2027-01-01", "2027-02-28", "2028-02-29", "2028-03-01"]) {
      const { min, max } = birthDateRange(today);
      assert.deepEqual([dayAfter(min, -1), min, max, dayAfter(max, 1)].map((date) => ageFromBirthDate(date, today)), [71, 70, 18, 17], today);
    }
  });
  it("reads today's age from the birth date, not the age stored with it", () => {
    const read = readAccountProfile({ profile: { ...base, age: 5, birthDate: birthDateRange().max } });
    assert.equal(read?.age, 18);
    assert.equal(readAccountProfile({ profile: { ...base, age: 30, birthDate: "x" } })?.birthDate, undefined);
  });
  it("still reads a profile saved before the age rule", () => {
    assert.equal(readAccountProfile({ profile: { ...base, age: 16 } })?.age, 16);
  });
});

describe("birth date chosen from three lists", () => {
  const range = birthDateRange("2026-12-26");
  const pick = (...steps: [BirthDatePart, string][]) => steps.reduce((value, [part, choice]) => withBirthDatePart(value, part, choice, range), "");
  it("builds the date in any order, and an unfinished one is refused", () => {
    assert.equal(pick(["day", "12"], ["month", "05"], ["year", "1996"]), "1996-05-12");
    assert.equal(pick(["year", "1996"], ["day", "12"], ["month", "05"]), "1996-05-12");
    assert.equal(profileFieldError("birthDate", pick(["year", "1996"], ["day", "12"]), "worker"), "invalidAge");
  });
  it("asks again for a day that the month does not have", () => {
    assert.equal(pick(["day", "31"], ["month", "02"]), "-02-");
    assert.equal(pick(["day", "29"], ["month", "02"], ["year", "1996"]), "1996-02-29");
    assert.equal(pick(["day", "29"], ["month", "02"], ["year", "1995"]), "1995-02-");
  });
  it("offers only dates of accepted ages", () => {
    const years = birthDateChoices("", range).year;
    assert.deepEqual([years[0], years.at(-1)], ["2008", "1955"]);
    assert.deepEqual(birthDateChoices("1955--", range).month, ["12"]);
    assert.equal(birthDateChoices("1955-12-", range).day[0], "27");
    assert.equal(birthDateChoices("2008-12-", range).day.at(-1), "26");
    assert.equal(birthDateChoices("1990-01-", range).day.length, 31);
  });
});

describe("account profile rules per role (2026-12-22)", () => {
  const base = { birthDate: "1996-05-12", phone: "+966 50 123 4567", nationality: "SA", address: "", city: "", branch: "", shift: "صباحي", idNumber: "" };
  it("accepts an empty address and city for every role", () => {
    const parsed = parseAccountProfile({ ...base, branch: "b1", idNumber: "1123456789" }, "worker");
    assert.ok("profile" in parsed);
    assert.equal(parsed.profile.address, undefined);
    assert.equal(parsed.profile.city, undefined);
  });
  it("never asks Follow-up, Applications or Developer for a branch or ID number", () => {
    for (const role of ["followup", "applications", "developer"] as const) {
      const parsed = parseAccountProfile({ ...base, branch: "b1", idNumber: "x" }, role);
      assert.ok("profile" in parsed, role);
      assert.equal(parsed.profile.branch, undefined, role);
      assert.equal(parsed.profile.idNumber, undefined, role);
    }
  });
  it("requires a branch of field staff and lets the Admin leave it empty", () => {
    for (const role of ["supervisor", "worker", "driver"] as const) {
      assert.deepEqual(parseAccountProfile({ ...base, idNumber: "2123456789" }, role), { error: "missingFields" }, role);
    }
    assert.ok("profile" in parseAccountProfile({ ...base, idNumber: "2123456789" }, "admin"));
  });
  it("requires a 10-digit iqama (2…) or national ID (1…) of the other roles", () => {
    for (const role of ["admin", "supervisor", "worker", "driver", "carwash"] as const) {
      assert.deepEqual(parseAccountProfile({ ...base, branch: "b1" }, role), { error: "missingFields" }, role);
      for (const idNumber of ["3123456789", "212345678", "21234567890", "21234a6789", "٢١٢٣٤٥٦٧٨٩"]) {
        assert.deepEqual(parseAccountProfile({ ...base, branch: "b1", idNumber }, role), { error: "invalidIdNumber" }, `${role} ${idNumber}`);
      }
      for (const idNumber of ["2123456789", "1123456789", "2123 456 789"]) {
        const parsed = parseAccountProfile({ ...base, branch: "b1", idNumber }, role);
        assert.ok("profile" in parsed, `${role} ${idNumber}`);
        assert.equal(parsed.profile.idNumber, idNumber.replace(/\s/g, ""));
      }
    }
  });
  it("still reads a profile saved without an ID number, branch, address or city", () => {
    const read = readAccountProfile({ profile: { age: 30, phone: "+966 50 123 4567", nationality: "SA", shift: "صباحي" } });
    assert.ok(read);
    assert.equal(read.branch, undefined);
  });
  it("reads and saves a local phone number with +966", () => {
    const read = readAccountProfile({ profile: { age: 30, phone: "0556998547", nationality: "SA", shift: "صباحي" } });
    assert.equal(read?.phone, "+966556998547");
    const parsed = parseAccountProfile({ ...base, phone: "0556998547" }, "followup");
    assert.ok("profile" in parsed);
    assert.equal(parsed.profile.phone, "+966556998547");
  });
});
