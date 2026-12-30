import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSakakaBranchName, ROLE_KEYS } from "../../lib/roles";
import { approvedAppMetadata, parseRegistrationDecision, validateRegistrationInput } from "../registration/model";
import { TERMS_VERSION } from "../terms/content";
import { isRequestableRole, MAX_ADMIN_ACCOUNTS, MAX_DEVELOPER_ACCOUNTS, REQUESTABLE_ROLES, resolveAccountStatus } from "./accounts";
import { hasPermission, resolveRoleFromAppMetadata } from "./permissions";

const form = { fullName: "Sara Ahmed", contact: "sara@example.com", password: "longenough1", confirmPassword: "longenough1", requestedRole: "worker", terms: TERMS_VERSION, locale: "en" };
const id = "3f1c2a9e-1b2c-4d5e-8f90-1234567890ab";

describe("account requests", () => {
  it("allows exactly one Admin, which can never be requested", () => {
    assert.equal(MAX_ADMIN_ACCOUNTS, 1);
    // Applications Department can be requested at sign-up (user decision 2026-12-22); the Admin still approves it.
    assert.deepEqual([...REQUESTABLE_ROLES], ["followup", "supervisor", "worker", "driver", "applications"]);
    for (const requestedRole of ["admin", "Admin"]) assert.deepEqual(validateRegistrationInput({ ...form, requestedRole }), { ok: false, error: "invalidRole" });
  });

  it("lets only the Admin give the Car Wash role, at approval, and never at sign-up (2026-12-19)", () => {
    assert.equal(isRequestableRole("carwash"), false);
    assert.deepEqual(validateRegistrationInput({ ...form, requestedRole: "carwash" }), { ok: false, error: "invalidRole" });
    const requestId = "00000000-0000-4000-8000-000000000001";
    assert.deepEqual(parseRegistrationDecision({ requestId, action: "approve", role: "carwash" }), { action: "approve", requestId, role: "carwash" });
    assert.deepEqual(parseRegistrationDecision({ requestId, action: "approve", role: "admin" }), { error: "invalidRole" });
  });

  it("recognises the Sakaka branches by name (Car Wash, 2026-12-19)", () => {
    for (const name of ["سكاكا التخصصي", "سكاكا المخطط", "Sakaka Center", "فرع سكاكا"]) assert.equal(isSakakaBranchName(name), true, name);
    for (const name of ["عرعر الخمسين", "القريات", "", null]) assert.equal(isSakakaBranchName(name), false, String(name));
  });

  it("allows exactly one Developer, which can never be requested", () => {
    assert.equal(MAX_DEVELOPER_ACCOUNTS, 1);
    assert.equal(isRequestableRole("developer"), false);
    for (const requestedRole of ["developer", "Developer"]) assert.deepEqual(validateRegistrationInput({ ...form, requestedRole }), { ok: false, error: "invalidRole" });
  });

  it("derives account status only from app_metadata", () => {
    assert.equal(resolveAccountStatus({ role: "admin" }), "active");
    assert.equal(resolveAccountStatus({ status: "invited", approved_role: "worker" }), "invited");
    assert.equal(resolveAccountStatus({ status: "pending", requested_role: "worker" }), "pending");
    assert.equal(resolveAccountStatus({ status: "pending", role: "worker" }), "active");
    assert.equal(resolveAccountStatus({}), "none");
    assert.equal(resolveAccountStatus(null), "none");
  });

  it("an approved account is active with exactly the approved role", () => {
    const meta = approvedAppMetadata({ role: "driver", username: "sara1", phone: null, reviewerId: id, now: new Date("2026-12-05T10:00:00Z"), terms: null });
    assert.equal(resolveRoleFromAppMetadata(meta), "driver");
    assert.equal(resolveAccountStatus(meta), "active");
  });
});

describe("Admin review of account requests", () => {
  it("only Admin and the protected Developer role may review requests", () => {
    for (const role of ROLE_KEYS) assert.equal(hasPermission(role, "accounts:review"), role === "admin" || role === "developer", role);
    assert.equal(hasPermission(null, "accounts:review"), false);
  });

  it("Admin cannot grant Admin or Developer to anyone", () => {
    for (const role of ["admin", "Admin", "developer", "Developer", "DEVELOPER"]) {
      assert.deepEqual(parseRegistrationDecision({ requestId: id, action: "approve", role }), { error: "invalidRole" });
    }
  });
});
