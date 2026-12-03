import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkProvisioning, generatePassword, holdsRole } from "./provisioning.mjs";

const developer = { key: "developer", name: "Developer", max: 1, emailVar: "DEVELOPER_EMAIL" };
const admin = { key: "admin", name: "Admin", max: 1, emailVar: "ADMIN_EMAIL" };
const users = [
  { email: "ali@example.com", app_metadata: { role: "admin" } },
  { email: "sara@example.com", app_metadata: { role: "worker" } },
];

describe("Developer provisioning", () => {
  it("allows creating the first Developer with a fresh email", () => {
    assert.equal(checkProvisioning({ users, email: "dev@example.com", role: developer, reservedEmails: ["ali@example.com"] }), null);
  });

  it("refuses a second Developer (by key or display name)", () => {
    for (const role of ["developer", "Developer"]) {
      const withDev = [...users, { email: "dev@example.com", app_metadata: { role } }];
      assert.match(checkProvisioning({ users: withDev, email: "other@example.com", role: developer }), /already exists/);
    }
  });

  it("never promotes an existing account, including the Admin", () => {
    assert.match(checkProvisioning({ users, email: "sara@example.com", role: developer }), /already has an account/);
    assert.match(checkProvisioning({ users, email: "ali@example.com", role: developer, reservedEmails: [" Ali@Example.com "] }), /must differ/);
  });

  it("requires a valid email", () => {
    assert.match(checkProvisioning({ users, email: "", role: developer }), /DEVELOPER_EMAIL/);
  });

  it("still allows only one Admin", () => {
    assert.match(checkProvisioning({ users, email: "new@example.com", role: admin }), /already exists/);
  });

  it("matches role holders and generates strong passwords", () => {
    assert.equal(holdsRole({ app_metadata: { role: "developer" } }, developer), true);
    assert.equal(holdsRole({ app_metadata: { role: "DEVELOPER" } }, developer), false);
    assert.equal(holdsRole({ user_metadata: { role: "developer" } }, developer), false);
    const password = generatePassword();
    assert.equal(password.length, 28);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[a-z]/);
    assert.match(password, /[2-9]/);
    assert.notEqual(generatePassword(), password);
  });
});
