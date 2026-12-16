import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { accountDisplayName, accountLabel } from "./display-name";

describe("account display name (server-held, audit v4)", () => {
  it("prefers the server-held app_metadata name over a self-edited user_metadata name", () => {
    assert.equal(accountDisplayName({ app_metadata: { full_name: " Sara Ahmed " }, user_metadata: { full_name: "Admin Ali" } }), "Sara Ahmed");
  });
  it("never falls back to user_metadata once the server holds the key, even when it is blank", () => {
    assert.equal(accountDisplayName({ app_metadata: { full_name: "" }, user_metadata: { full_name: "Admin Ali" } }), null);
    assert.equal(accountLabel({ app_metadata: { full_name: "", username: "emp1002" }, user_metadata: { full_name: "Admin Ali" } }), "emp1002");
  });
  it("falls back to user_metadata only for legacy accounts without the key", () => {
    assert.equal(accountDisplayName({ app_metadata: { role: "worker" }, user_metadata: { full_name: "Old Name" } }), "Old Name");
  });
  it("labels with the username, then the fallback, and ignores non-string values", () => {
    assert.equal(accountLabel({ app_metadata: { full_name: 42, username: "emp7" } }), "emp7");
    assert.equal(accountLabel({}, "x"), "x");
    assert.equal(accountLabel({ app_metadata: null, user_metadata: "bad" }), "—");
  });
});
