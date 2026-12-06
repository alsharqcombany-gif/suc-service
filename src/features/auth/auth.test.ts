import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DASHBOARD_KEYS, ROLE_KEYS, SYSTEM_ROLES } from "../../lib/roles";
import { applySessionCookiePolicy, shouldPersistSession } from "../../lib/supabase/cookie-policy";
import { isPrivilegedSupabaseKey, SupabaseConfigError, validateSupabasePublicEnv } from "../../lib/supabase/env";
import { mapAuthError, validateEmail, validateNewPassword } from "./errors";
import {
  accessibleDashboards,
  dashboardPermission,
  hasPermission,
  PERMISSIONS,
  permissionsForRole,
  resolveEffectiveRole,
  resolveRoleFromAppMetadata,
  ROLE_PERMISSIONS,
} from "./permissions";
import { getRoleHomePath, isPublicLocalizedPath, localeFromPath, loginPath, safeNextPath } from "./routes";

function fakeJwt(payload: object): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("roles and permissions", () => {
  it("defines exactly the approved roles, each with a permission set", () => {
    assert.deepEqual(SYSTEM_ROLES, ["Admin", "Follow-up Department", "Maintenance Supervisor", "Worker", "Driver", "Developer"]);
    assert.deepEqual([...DASHBOARD_KEYS], ["admin", "followup", "supervisor", "worker", "driver"]);
    assert.deepEqual(Object.keys(ROLE_PERMISSIONS).sort(), [...ROLE_KEYS].sort());
    for (const permissions of Object.values(ROLE_PERMISSIONS)) {
      for (const permission of permissions) assert.ok(PERMISSIONS.includes(permission));
    }
  });

  it("limits every business role to its own dashboard (existing five roles unchanged)", () => {
    assert.deepEqual(ROLE_PERMISSIONS.admin, ["dashboard:admin", "accounts:review", "branches:manage", "communications:manage", "tracking:manage", "support:use", "support:manage", "reports:view", "reports:financial"]);
    for (const role of DASHBOARD_KEYS) {
      assert.deepEqual(accessibleDashboards(role), [role]);
      for (const other of DASHBOARD_KEYS) {
        assert.equal(hasPermission(role, dashboardPermission(other)), role === other, `${role} → ${other}`);
      }
    }
  });

  it("grants Communications to Admin, Follow-up, Maintenance Supervisor, and Developer only", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "communications:manage"), ["admin", "followup", "supervisor", "developer"].includes(role), role);
    }
  });

  it("limits field tracking reports and maintenance photos to Maintenance Supervisor (and Developer)", () => {
    for (const role of ROLE_KEYS) {
      const allowed = role === "supervisor" || role === "developer";
      assert.equal(hasPermission(role, "tracking:report"), allowed, role);
      assert.equal(hasPermission(role, "maintenance-photos:upload"), allowed, role);
      assert.equal(hasPermission(role, "tracking:manage"), role === "admin" || role === "developer", role);
    }
  });

  it("gives every role its own technical support, and the support desk to Admin and Developer only", () => {
    for (const role of ROLE_KEYS) {
      assert.equal(hasPermission(role, "support:use"), true, role);
      assert.equal(hasPermission(role, "support:manage"), role === "admin" || role === "developer", role);
    }
    assert.equal(hasPermission(null, "support:use"), false);
  });

  it("gives Developer every permission and every department's dashboard", () => {
    assert.deepEqual([...permissionsForRole("developer")], [...PERMISSIONS]);
    assert.deepEqual(accessibleDashboards("developer"), [...DASHBOARD_KEYS]);
    for (const dashboard of DASHBOARD_KEYS) assert.equal(hasPermission("developer", dashboardPermission(dashboard)), true, dashboard);
    assert.equal(hasPermission("developer", "accounts:review"), true);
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
  it("rejects open redirects and accepts localized same-origin paths", () => {
    assert.equal(safeNextPath("/en/roles/worker"), "/en/roles/worker");
    assert.equal(safeNextPath("/ar?tab=1"), "/ar?tab=1");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "/%5Cevil", "evil", "/xx/page", "", null, 42, "/en/\nset-cookie", "/" + "a".repeat(600)]) {
      assert.equal(safeNextPath(bad), null, String(bad));
    }
  });

  it("treats only sign-in and password pages as public", () => {
    for (const path of ["/ar/start", "/en/login", "/hi/forgot-password", "/ur/reset-password", "/ar/register", "/ar/register/pending"]) {
      assert.equal(isPublicLocalizedPath(path), true, path);
    }
    for (const path of ["/ar", "/en/roles/admin", "/ar/login/extra", "/xx/login", "/ar/roles/login", "/en/account", "/en/account/profile", "/en/admin/registration-requests", "/en/register/verify", "/en/account/setup"]) {
      assert.equal(isPublicLocalizedPath(path), false, path);
    }
  });

  it("builds role home and login paths", () => {
    assert.equal(getRoleHomePath("en", "followup"), "/en");
    assert.equal(getRoleHomePath("ar", "driver"), "/ar/roles/driver");
    assert.equal(getRoleHomePath("en", "developer"), "/en/developer");
    assert.equal(loginPath("en", { next: "/en/roles/admin", error: undefined }), "/en/login?next=%2Fen%2Froles%2Fadmin");
    assert.equal(localeFromPath("/hi/reset-password"), "hi");
    assert.equal(localeFromPath(null), "ar");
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
