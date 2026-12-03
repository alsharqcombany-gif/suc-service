import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ROLE_KEYS } from "../../lib/roles";
import {
  approvedAppMetadata,
  MAX_ADMIN_ACCOUNTS,
  MAX_DEVELOPER_ACCOUNTS,
  parseReviewDecision,
  REQUESTABLE_ROLES,
  resolveAccountStatus,
  toPendingAccount,
  validateAccountRequest,
} from "./accounts";
import { hasPermission } from "./permissions";

const valid = { fullName: "  Sara   Ahmed ", email: " Sara@Example.com ", requestedRole: "worker", password: "longenough1", confirmPassword: "longenough1" };

describe("account requests", () => {
  it("allows exactly one Admin, which can never be requested", () => {
    assert.equal(MAX_ADMIN_ACCOUNTS, 1);
    assert.deepEqual([...REQUESTABLE_ROLES], ["followup", "supervisor", "worker", "driver"]);
    assert.deepEqual(validateAccountRequest({ ...valid, requestedRole: "admin" }), { ok: false, error: "invalidRole" });
    assert.deepEqual(validateAccountRequest({ ...valid, requestedRole: "Admin" }), { ok: false, error: "invalidRole" });
  });

  it("allows exactly one Developer, which can never be requested", () => {
    assert.equal(MAX_DEVELOPER_ACCOUNTS, 1);
    assert.equal((REQUESTABLE_ROLES as readonly string[]).includes("developer"), false);
    for (const requestedRole of ["developer", "Developer"]) {
      assert.deepEqual(validateAccountRequest({ ...valid, requestedRole }), { ok: false, error: "invalidRole" });
    }
  });

  it("normalizes and accepts a valid request", () => {
    assert.deepEqual(validateAccountRequest(valid), {
      ok: true,
      request: { fullName: "Sara Ahmed", email: "sara@example.com", requestedRole: "worker", password: "longenough1" },
    });
  });

  it("rejects invalid input", () => {
    assert.deepEqual(validateAccountRequest({ ...valid, fullName: "" }), { ok: false, error: "missingFields" });
    assert.deepEqual(validateAccountRequest({ ...valid, fullName: "A" }), { ok: false, error: "invalidName" });
    assert.deepEqual(validateAccountRequest({ ...valid, fullName: "<script>" }), { ok: false, error: "invalidName" });
    assert.deepEqual(validateAccountRequest({ ...valid, email: "nope" }), { ok: false, error: "invalidEmail" });
    assert.deepEqual(validateAccountRequest({ ...valid, requestedRole: "superuser" }), { ok: false, error: "invalidRole" });
    assert.deepEqual(validateAccountRequest({ ...valid, password: "short", confirmPassword: "short" }), { ok: false, error: "passwordTooShort" });
    assert.deepEqual(validateAccountRequest({ ...valid, confirmPassword: "different1" }), { ok: false, error: "passwordMismatch" });
  });

  it("derives account status only from app_metadata", () => {
    assert.equal(resolveAccountStatus({ role: "admin" }), "active");
    assert.equal(resolveAccountStatus({ status: "pending", requested_role: "worker" }), "pending");
    assert.equal(resolveAccountStatus({ status: "pending", role: "worker" }), "active");
    assert.equal(resolveAccountStatus({}), "none");
    assert.equal(resolveAccountStatus(null), "none");
  });
});

describe("Admin review of account requests", () => {
  const id = "3f1c2a9e-1b2c-4d5e-8f90-1234567890ab";

  it("only Admin and the protected Developer role may review requests", () => {
    for (const role of ROLE_KEYS) assert.equal(hasPermission(role, "accounts:review"), role === "admin" || role === "developer", role);
    assert.equal(hasPermission(null, "accounts:review"), false);
  });

  it("never assigns Admin and rejects malformed input", () => {
    assert.deepEqual(parseReviewDecision({ userId: id, action: "approve", role: "worker" }), { action: "approve", userId: id, role: "worker" });
    assert.deepEqual(parseReviewDecision({ userId: id, action: "approve", role: "admin" }), { error: "invalidRole" });
    assert.deepEqual(parseReviewDecision({ userId: id, action: "reject", role: "" }), { action: "reject", userId: id });
    assert.deepEqual(parseReviewDecision({ userId: "not-a-uuid", action: "approve", role: "worker" }), { error: "invalidRequest" });
    assert.deepEqual(parseReviewDecision({ userId: id, action: "delete", role: "worker" }), { error: "invalidRequest" });
  });

  it("Admin cannot grant Developer to anyone, including themselves", () => {
    // The review action is Admin's only write path; it accepts only requestable roles.
    for (const role of ["developer", "Developer", "DEVELOPER"]) {
      assert.deepEqual(parseReviewDecision({ userId: id, action: "approve", role }), { error: "invalidRole" });
    }
    // It also changes only pending accounts; active Admin and Developer accounts are never pending.
    assert.equal(resolveAccountStatus({ role: "admin" }), "active");
    assert.equal(resolveAccountStatus({ role: "developer" }), "active");
    assert.equal(toPendingAccount({ id, app_metadata: { role: "developer" } }), null);
    assert.equal(toPendingAccount({ id, app_metadata: { status: "pending", requested_role: "developer" } })?.requestedRole, null);
  });

  it("approval grants the role and closes the request", () => {
    const meta = approvedAppMetadata("driver", id, new Date("2026-12-03T10:00:00Z"));
    assert.deepEqual(meta, { role: "driver", status: "approved", reviewed_by: id, reviewed_at: "2026-12-03T10:00:00.000Z" });
    assert.equal(resolveAccountStatus({ requested_role: "driver", ...meta }), "active");
  });

  it("lists only pending accounts with safe fields", () => {
    assert.deepEqual(
      toPendingAccount({ id, email: "a@b.co", app_metadata: { status: "pending", requested_role: "worker", requested_at: "2026-12-03T09:00:00Z" }, user_metadata: { full_name: "Sara" } }),
      { id, fullName: "Sara", email: "a@b.co", requestedRole: "worker", requestedAt: "2026-12-03T09:00:00Z" },
    );
    assert.equal(toPendingAccount({ id, app_metadata: { role: "admin" } }), null);
    assert.equal(toPendingAccount({ id, app_metadata: {} }), null);
    assert.equal(toPendingAccount({ id, app_metadata: { status: "pending", requested_role: "admin" } })?.requestedRole, null);
  });
});
