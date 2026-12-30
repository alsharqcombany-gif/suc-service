import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isCritical, TERMS_NOTICE, type FeedItem } from "../notifications/model";
import { resolveEffectiveRole } from "../auth/permissions";
import { approvalPercent, approvalsFrom, type ApprovalAccount } from "./approvals";
import { TERMS_INTRO, TERMS_SECTIONS, TERMS_TITLE, TERMS_VERSION } from "./content";

const account = (id: string, change: Partial<ApprovalAccount> = {}): ApprovalAccount => ({
  id, email: `${id}@example.com`, app_metadata: { role: "worker", username: id, full_name: `Name ${id}` }, user_metadata: {}, branch: "سكاكا", closed: false, accepted_at: null, seen_at: null, ...change,
});
const roleOf = (item: ApprovalAccount) => resolveEffectiveRole(item, "dev@example.com");

test("every account that can sign in is in exactly one group; the others are counted apart", () => {
  const result = approvalsFrom([
    account("a", { accepted_at: "2026-12-30T10:00:00Z" }),
    account("b", { accepted_at: "2026-12-30T12:00:00Z" }),
    account("c"),
    account("admin", { app_metadata: { role: "admin" } }),
    account("dev", { email: "dev@example.com", app_metadata: { role: "developer" } }),
    account("suspended", { closed: true, accepted_at: "2026-12-30T10:00:00Z" }),
    account("nobody", { app_metadata: {} }),
  ], roleOf);
  assert.deepEqual(result.agreed.map((row) => row.id), ["b", "a"], "the latest first");
  assert.deepEqual(result.waiting.map((row) => row.id), ["c", "admin", "dev"], "the Admin and the Developer are asked like everyone");
  assert.deepEqual(result.left, { closed: 1, noRole: 1 });
  assert.equal(result.waiting[1].username, "admin@example.com", "no username: the address it signs in with");
});

test("never complete while someone is missing", () => {
  assert.equal(approvalPercent(0, 0), 0);
  assert.equal(approvalPercent(199, 200), 99);
  assert.equal(approvalPercent(200, 200), 100);
});

test("the notification is critical", () => {
  const item = { id: "n:1", source: "direct", category: "approvals", priority: "urgent", occurredAt: "2026-12-30T10:00:00Z", read: false, title: TERMS_NOTICE, body: "1.0" } as FeedItem;
  assert.equal(isCritical(item), true);
});

test("the text cannot change without a new version", () => {
  const text = createHash("sha256").update(JSON.stringify([TERMS_TITLE, TERMS_INTRO, TERMS_SECTIONS])).digest("hex");
  // People agreed to exactly this text under this number. A new text: raise TERMS_VERSION, add its line here, and run terms_publish() after deploying.
  const known: Readonly<Record<string, string>> = { "1.0": "a1627245a1924ae52d378c8b030834f21652a0dd617d5a43f30afdd5b690822e" };
  assert.equal(text, known[TERMS_VERSION]);
});
