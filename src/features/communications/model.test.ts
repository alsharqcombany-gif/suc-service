import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLE_KEYS } from "../../lib/roles";
import { eligibleContacts, isAttachmentKind, isCommunicationContactRole, isContactId, matchesContactSearch, parseCaption, parseMessageBody, MESSAGE_MAX_LENGTH } from "./model";

test("every role may be contacted, Worker and Driver included (2026-12-17)", () => {
  const allowed = ROLE_KEYS.filter((role) => isCommunicationContactRole(role));
  assert.deepEqual(allowed, [...ROLE_KEYS]);
  assert.equal(isCommunicationContactRole("worker"), true);
  assert.equal(isCommunicationContactRole("driver"), true);
  assert.equal(isCommunicationContactRole("Worker"), false);
  assert.equal(isCommunicationContactRole("manager"), false);
  assert.equal(isCommunicationContactRole(null), false);
});

test("drops ineligible rows even if a source returns them", () => {
  const rows = [{ role: "followup" }, { role: "worker" }, { role: "Driver" }, { role: "supervisor" }, { role: undefined }, { role: "owner" }];
  assert.deepEqual(eligibleContacts(rows).map((row) => row.role), ["followup", "worker", "supervisor"]);
});

test("validates contact ids", () => {
  assert.equal(isContactId("4f6c1e1a-1c2b-4c3d-8e9f-0a1b2c3d4e5f"), true);
  assert.equal(isContactId("4f6c1e1a"), false);
  assert.equal(isContactId(42), false);
});

test("trims messages and rejects empty or oversized ones", () => {
  assert.equal(parseMessageBody("  مرحبا  "), "مرحبا");
  assert.equal(parseMessageBody("   "), null);
  assert.equal(parseMessageBody(undefined), null);
  assert.equal(parseMessageBody("x".repeat(MESSAGE_MAX_LENGTH)), "x".repeat(MESSAGE_MAX_LENGTH));
  assert.equal(parseMessageBody("x".repeat(MESSAGE_MAX_LENGTH + 1)), null);
});

test("searches by name, username, and role label", () => {
  const contact = { name: "Sara Ahmed", username: "emp1002" };
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "sara"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "EMP1002"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "المتابعة"), true);
  assert.equal(matchesContactSearch(contact, "قسم المتابعة", "  "), true);
  assert.equal(matchesContactSearch({ name: null, username: null }, "مشرف الصيانة", "sara"), false);
});

test("an attachment's caption is optional, trimmed, and limited like a message", () => {
  assert.equal(parseCaption(null), "");
  assert.equal(parseCaption(undefined), "");
  assert.equal(parseCaption("   "), "");
  assert.equal(parseCaption("  صورة العطل  "), "صورة العطل");
  assert.equal(parseCaption("a".repeat(MESSAGE_MAX_LENGTH)), "a".repeat(MESSAGE_MAX_LENGTH));
  assert.equal(parseCaption("a".repeat(MESSAGE_MAX_LENGTH + 1)), null);
  assert.equal(parseCaption(42), null);
});

test("only image and voice attachments are recognized", () => {
  assert.equal(isAttachmentKind("image"), true);
  assert.equal(isAttachmentKind("voice"), true);
  assert.equal(isAttachmentKind("video"), false);
  assert.equal(isAttachmentKind(null), false);
});
