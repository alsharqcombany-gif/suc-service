import { TERMS_VERSION } from "../terms/content";
import assert from "node:assert/strict";
import { loginEmailByName } from "../auth/login-name";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";
import { createAuditLogger } from "../audit/logger";
import { InMemoryAuditStore } from "../audit/store";
import { hasPermission, resolveRoleFromAppMetadata } from "../auth/permissions";
import { resolveAccountStatus } from "../auth/accounts";
import { ROLE_KEYS } from "../../lib/roles";
import { InMemoryAccountGateway, InMemoryRegistrationRepository } from "./memory";
import {
  APPROVAL_CLAIM_TTL_MS,
  approvedAppMetadata,
  authEmailFor,
  isInternalEmail,
  normalizePhone,
  normalizeUsername,
  parseLoginIdentifier,
  parseRegistrationDecision,
  rateLimitBucket,
  validateRegistrationInput,
} from "./model";
import { createRegistrationService, type Reviewer } from "./service";

const ADMIN: Reviewer = { id: "11111111-1111-4111-8111-111111111111", role: "admin" };
const ADMIN_2: Reviewer = { id: "22222222-2222-4222-8222-222222222222", role: "developer" };
const PASSWORD = "longenough1";
const form = { fullName: "  Sara   Ahmed ", contact: " Sara@Example.com ", password: PASSWORD, confirmPassword: PASSWORD, requestedRole: "worker", terms: TERMS_VERSION, locale: "en" };
const client = { ip: "203.0.113.7" };

function setup(start = new Date("2026-12-05T10:00:00Z")) {
  let now = start;
  const clock = () => now;
  const repository = new InMemoryRegistrationRepository(clock);
  const accounts = new InMemoryAccountGateway((password, hash) => bcrypt.compareSync(password, hash));
  const store = new InMemoryAuditStore();
  const logger = createAuditLogger({ store, clock, onFailure: () => {} });
  const errors: string[] = [];
  const service = createRegistrationService({
    repository,
    accounts,
    // Real bcrypt at the lowest cost, to keep tests fast.
    hashPassword: (password) => bcrypt.hash(password, 4),
    clock,
    audit: async (event) => {
      // The real logger: invalid events (unknown action, bad entity) throw here.
      const result = await logger.record(event);
      if (result.status === "failed") throw result.error;
    },
    onError: (source) => errors.push(source),
  });
  const signIn = (identifier: string, password: string) => {
    const parsed = parseLoginIdentifier(identifier)!;
    return accounts.signIn(parsed.identifier, parsed.phone, password);
  };
  return { service, repository, accounts, store, errors, signIn, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

/** Submits and returns the queued request (with its system-assigned username). */
async function submit(env: ReturnType<typeof setup>, overrides: Partial<typeof form> = {}) {
  const result = await env.service.submit({ ...form, ...overrides }, client);
  assert.ok(result.ok && result.username, "a username was assigned");
  const request = (await env.service.listPending()).find((r) => r.username === result.username);
  assert.ok(request);
  return request;
}

describe("registration input validation", () => {
  it("normalizes a valid request; one contact field holds an email or a mobile number", () => {
    assert.deepEqual(validateRegistrationInput(form), {
      ok: true,
      value: { fullName: "Sara Ahmed", email: "sara@example.com", phone: null, password: PASSWORD, requestedRole: "worker", locale: "en" },
    });
    const byPhone = validateRegistrationInput({ ...form, contact: "050 123 4567", locale: "xx" });
    assert.ok(byPhone.ok && byPhone.value.email === null && byPhone.value.phone === "+966501234567" && byPhone.value.locale === "ar");
  });

  it("rejects invalid input", () => {
    assert.deepEqual(validateRegistrationInput({ ...form, fullName: "" }), { ok: false, error: "missingFields" });
    assert.deepEqual(validateRegistrationInput({ ...form, contact: "  " }), { ok: false, error: "contactRequired" });
    assert.deepEqual(validateRegistrationInput({ ...form, requestedRole: "" }), { ok: false, error: "missingFields" });
    assert.deepEqual(validateRegistrationInput({ ...form, password: "" }), { ok: false, error: "missingFields" });
    assert.deepEqual(validateRegistrationInput({ ...form, fullName: "A" }), { ok: false, error: "invalidName" });
    assert.deepEqual(validateRegistrationInput({ ...form, fullName: "<b>x</b>" }), { ok: false, error: "invalidName" });
    assert.deepEqual(validateRegistrationInput({ ...form, contact: "not@an-email" }), { ok: false, error: "invalidEmail" });
    assert.deepEqual(validateRegistrationInput({ ...form, contact: "call me" }), { ok: false, error: "invalidPhone" });
    assert.deepEqual(validateRegistrationInput({ ...form, contact: "123" }), { ok: false, error: "invalidPhone" });
    assert.deepEqual(validateRegistrationInput({ ...form, password: "short", confirmPassword: "short" }), { ok: false, error: "passwordTooShort" });
    assert.deepEqual(validateRegistrationInput({ ...form, confirmPassword: "different1" }), { ok: false, error: "passwordMismatch" });
    const long = "é".repeat(37);
    assert.deepEqual(validateRegistrationInput({ ...form, password: long, confirmPassword: long }), { ok: false, error: "passwordTooLong" });
  });

  it("asks for agreement to the terms, and to the version shown now", () => {
    for (const terms of ["", "on", "0.9"]) assert.deepEqual(validateRegistrationInput({ ...form, terms }), { ok: false, error: "termsRequired" }, terms);
  });

  it("never accepts Admin, Developer, or unknown roles from the public form", () => {
    for (const requestedRole of ["admin", "Admin", "developer", "Developer", "superuser"]) {
      assert.equal(validateRegistrationInput({ ...form, requestedRole }).ok, false, requestedRole);
    }
  });

  it("normalizes usernames, phones, and sign-in identifiers", () => {
    assert.equal(normalizeUsername(" EMP1001 "), "emp1001");
    assert.equal(normalizeUsername("<script>"), null);
    for (const input of ["0501234567", "501234567", "+966501234567", "00966501234567", "966501234567", "050 123 4567", "+966 (50) 123-4567"]) {
      assert.equal(normalizePhone(input), "+966501234567", input);
    }
    // Egypt (temporary test region): local and international forms meet in E.164.
    for (const input of ["01153987654", "0115 398 7654", "201153987654", "+201153987654", "00201153987654"]) {
      assert.equal(normalizePhone(input), "+201153987654", input);
    }
    for (const input of ["123", "05012345", "abc", "+0123456789", "0".repeat(40), "01353987654", "0115398765"]) assert.equal(normalizePhone(input), null, input);
    assert.deepEqual(parseLoginIdentifier("01153987654"), { identifier: "01153987654", phone: "+201153987654" });
    assert.deepEqual(parseLoginIdentifier(" Sara@Example.com "), { identifier: "sara@example.com", phone: null });
    assert.deepEqual(parseLoginIdentifier("0501234567"), { identifier: "0501234567", phone: "+966501234567" });
    assert.deepEqual(parseLoginIdentifier("EMP1001"), { identifier: "emp1001", phone: null });
    assert.equal(parseLoginIdentifier("  "), null);
  });

  it("uses an internal, never-shown address only for accounts without an email", () => {
    assert.equal(authEmailFor("emp1001", "sara@example.com"), "sara@example.com");
    assert.ok(isInternalEmail(authEmailFor("emp1001", null)));
    assert.equal(isInternalEmail("sara@example.com"), false);
    assert.equal(rateLimitBucket("ip", "1.2.3.4").includes("1.2.3.4"), false);
  });
});

describe("Admin decisions", () => {
  const id = "3f1c2a9e-1b2c-4d5e-8f90-1234567890ab";

  it("only Admin and Developer hold accounts:review", () => {
    for (const role of ROLE_KEYS) assert.equal(hasPermission(role, "accounts:review"), role === "admin" || role === "developer", role);
  });

  it("accepts only requestable roles and well-formed ids", () => {
    assert.deepEqual(parseRegistrationDecision({ requestId: id, action: "approve", role: "driver" }), { action: "approve", requestId: id, role: "driver" });
    assert.deepEqual(parseRegistrationDecision({ requestId: id, action: "reject", role: "" }), { action: "reject", requestId: id });
    for (const role of ["admin", "developer", "Admin", ""]) assert.deepEqual(parseRegistrationDecision({ requestId: id, action: "approve", role }), { error: "invalidRole" });
    assert.deepEqual(parseRegistrationDecision({ requestId: "1 OR 1=1", action: "approve", role: "worker" }), { error: "invalidRequest" });
    assert.deepEqual(parseRegistrationDecision({ requestId: id, action: "delete", role: "worker" }), { error: "invalidRequest" });
  });

  it("an approved account carries the role, username, and contact phone", () => {
    const meta = approvedAppMetadata({ role: "driver", username: "emp1001", phone: "+966501234567", reviewerId: ADMIN.id, now: new Date(), terms: null });
    assert.equal("terms" in meta, false, "a request from before the terms were asked for");
    assert.equal(resolveRoleFromAppMetadata(meta), "driver");
    assert.equal(resolveAccountStatus(meta), "active");
    assert.equal(meta.username, "emp1001");
    assert.equal(meta.contact_phone, "+966501234567");
  });
});

describe("registration flow (integration, in-memory adapters)", () => {
  it("assigns a unique username per request and stores the password only as a bcrypt hash; no account yet", async () => {
    const env = setup();
    const first = await submit(env);
    const second = await submit(env, { contact: "0501234567" });
    assert.equal(first.username, "emp1001");
    assert.equal(second.username, "emp1002");
    assert.equal(env.accounts.users.size, 0);
    assert.equal("passwordHash" in first, false, "listings never expose the hash");
    for (const row of env.repository.rows.values()) assert.match(row.passwordHash, /^\$2[ab]\$04\$/);
    assert.equal(JSON.stringify([...env.repository.rows.values()]).includes(PASSWORD), false);
    assert.deepEqual(env.signIn("emp1001", PASSWORD), { authenticated: false });
    assert.deepEqual(env.errors, []);
  });

  it("approval creates the account with the assigned username, the applicant's password, and the Admin-chosen role", async () => {
    const env = setup();
    const request = await submit(env);
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "supervisor" }, ADMIN), { ok: true, outcome: "approved" });
    for (const identifier of [request.username, request.username.toUpperCase(), "sara@example.com"]) {
      assert.deepEqual(env.signIn(identifier, PASSWORD), { authenticated: true, role: "supervisor" }, identifier);
    }
    assert.equal(env.signIn(request.username, "wrong-password").authenticated, false);
    assert.equal(env.repository.rows.size, 0, "request, personal data, and hash removed from the queue");
  });

  it("phone applicants get an internal sign-in address and sign in with username or phone", async () => {
    const env = setup();
    const request = await submit(env, { contact: "0559876543" });
    await env.service.review({ action: "approve", requestId: request.id, role: "driver" }, ADMIN);
    const [user] = env.accounts.users.values();
    assert.ok(isInternalEmail(user.email));
    assert.deepEqual(env.signIn(request.username, PASSWORD), { authenticated: true, role: "driver" });
    assert.deepEqual(env.signIn("+966 55 987 6543", PASSWORD), { authenticated: true, role: "driver" });
  });

  it("keeps the version of the terms agreed to, and when, on the approved account", async () => {
    const env = setup();
    assert.deepEqual(await env.service.submit({ ...form, terms: "" }, client), { ok: false, error: "termsRequired" });
    assert.equal(env.repository.rows.size, 0);
    const request = await submit(env);
    env.advance(3_600_000);
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    const [user] = env.accounts.users.values();
    assert.deepEqual(user.appMetadata.terms, { version: TERMS_VERSION, at: "2026-12-05T10:00:00.000Z" });
  });

  it("signs in with the person's name while only one account has it", async () => {
    const env = setup();
    const first = await submit(env, { fullName: "السيد حجازى", contact: "0559876543" });
    await env.service.review({ action: "approve", requestId: first.id, role: "worker" }, ADMIN);
    for (const name of ["السيد حجازى", "  السيد   حجازي "]) assert.deepEqual(env.signIn(name, PASSWORD), { authenticated: true, role: "worker" }, name);
    assert.equal(env.signIn("السيد حجازي", "wrong-password").authenticated, false);
    assert.equal(env.signIn("السيد", PASSWORD).authenticated, false);
    const second = await submit(env, { fullName: "السيد حجازي", contact: "0501234567" });
    await env.service.review({ action: "approve", requestId: second.id, role: "driver" }, ADMIN);
    assert.equal(env.signIn("السيد حجازى", PASSWORD).authenticated, false);
    assert.deepEqual(env.signIn(second.username, PASSWORD), { authenticated: true, role: "driver" });
  });

  it("never finds an Admin or Developer by name", () => {
    const account = (role: string, full_name: string) => ({ email: `${role}@example.com`, app_metadata: { role, status: "active", full_name } });
    const accounts = [account("admin", "Ali"), account("developer", "Developer"), account("worker", "MD ShIHAB")];
    assert.equal(loginEmailByName(accounts, "ali"), null);
    assert.equal(loginEmailByName(accounts, "developer"), null);
    assert.equal(loginEmailByName(accounts, " "), null);
    assert.equal(loginEmailByName(accounts, "md shihab"), "worker@example.com");
  });

  it("rejection deletes the request and its data; no account is ever created", async () => {
    const env = setup();
    const request = await submit(env);
    assert.deepEqual(await env.service.review({ action: "reject", requestId: request.id }, ADMIN), { ok: true, outcome: "rejected" });
    assert.equal(env.repository.rows.size, 0);
    assert.equal(env.accounts.users.size, 0);
    assert.deepEqual(await env.service.review({ action: "reject", requestId: request.id }, ADMIN), { ok: false, error: "notPending" });
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: false, error: "notPending" });
    // The person may apply again; IDs are never reused.
    assert.equal((await submit(env)).username, "emp1002");
  });

  it("does not reveal emails or phones that already have an account or an open request", async () => {
    const env = setup();
    const request = await submit(env);
    assert.deepEqual(await env.service.submit(form, { ip: "198.51.100.1" }), { ok: true, username: null });
    assert.equal(env.repository.rows.size, 1);
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    assert.deepEqual(await env.service.submit(form, { ip: "198.51.100.2" }), { ok: true, username: null });
    assert.equal(env.repository.rows.size, 0);
  });

  it("concurrent duplicate submissions store one request", async () => {
    const env = setup();
    const results = await Promise.all([1, 2, 3].map((i) => env.service.submit(form, { ip: `198.51.100.${i}` })));
    assert.ok(results.every((r) => r.ok));
    assert.equal(env.repository.rows.size, 1);
  });

  it("rate-limits by IP, by email, and by phone", async () => {
    const env = setup();
    for (let i = 0; i < 5; i++) assert.equal((await env.service.submit({ ...form, contact: `p${i}@example.com` }, client)).ok, true);
    assert.deepEqual(await env.service.submit({ ...form, contact: "p9@example.com" }, client), { ok: false, error: "rateLimited" });

    const env2 = setup();
    for (let i = 0; i < 3; i++) assert.equal((await env2.service.submit({ ...form, contact: "0501234567" }, { ip: `198.51.100.${i}` })).ok, true);
    assert.deepEqual(await env2.service.submit({ ...form, contact: "0501234567" }, { ip: "198.51.100.99" }), { ok: false, error: "rateLimited" });
  });

  it("returns validation errors without storing anything", async () => {
    const env = setup();
    assert.deepEqual(await env.service.submit({ ...form, requestedRole: "admin" }, client), { ok: false, error: "invalidRole" });
    assert.deepEqual(await env.service.submit({ ...form, contact: "" }, client), { ok: false, error: "contactRequired" });
    assert.equal(env.repository.rows.size, 0);
  });

  it("concurrent approvals create exactly one account", async () => {
    const env = setup();
    const request = await submit(env);
    const results = await Promise.all([
      env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN),
      env.service.review({ action: "approve", requestId: request.id, role: "driver" }, ADMIN_2),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(env.accounts.users.size, 1);
    assert.equal(env.accounts.welcomes.length, 1, "one welcome");
  });

  it("a new account gets one welcome with its name; a rejected request none", async () => {
    const env = setup();
    const rejected = await submit(env, { contact: "0501234567" });
    await env.service.review({ action: "reject", requestId: rejected.id }, ADMIN);
    const request = await submit(env);
    env.accounts.failNextCreate = true;
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    assert.deepEqual(env.accounts.welcomes, [], "no account, no welcome");
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    const [user] = env.accounts.users.values();
    assert.deepEqual(env.accounts.welcomes, [{ userId: user.id, fullName: "Sara Ahmed" }]);
  });

  it("a failed welcome never undoes the approval", async () => {
    const env = setup();
    const request = await submit(env);
    env.accounts.failNextWelcome = true;
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: true, outcome: "approved" });
    assert.deepEqual(env.errors, ["welcome"]);
    assert.equal(env.repository.rows.size, 0);
  });

  it("approve and reject racing: exactly one wins", async () => {
    const env = setup();
    const request = await submit(env);
    const results = await Promise.all([
      env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN),
      env.service.review({ action: "reject", requestId: request.id }, ADMIN_2),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    const winner = results.find((r) => r.ok);
    assert.equal(env.accounts.users.size, winner && winner.ok && winner.outcome === "approved" ? 1 : 0);
  });

  it("a failed account creation returns the request to the queue", async () => {
    const env = setup();
    const request = await submit(env);
    env.accounts.failNextCreate = true;
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: false, error: "failed" });
    const [again] = await env.service.listPending();
    assert.equal(again.inProgress, false);
    assert.equal(env.accounts.users.size, 0);
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: true, outcome: "approved" });
  });

  it("reports an existing account instead of creating a duplicate", async () => {
    const env = setup();
    const request = await submit(env);
    await env.accounts.createAccount({ authEmail: "sara@example.com", passwordHash: "x", fullName: "X", locale: "en", appMetadata: { role: "worker", username: "other" } });
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: false, error: "accountExists" });
    assert.equal(env.accounts.users.size, 1);
    assert.equal((await env.service.listPending()).length, 1, "back in the queue, so it can be rejected");
  });

  it("an abandoned approval claim can be retaken after it expires", async () => {
    const env = setup();
    const request = await submit(env);
    await env.repository.claim(request.id, ADMIN_2.id, new Date("2026-12-05T10:00:00Z"), new Date(0));
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: false, error: "notPending" });
    env.advance(APPROVAL_CLAIM_TTL_MS + 1);
    assert.deepEqual(await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN), { ok: true, outcome: "approved" });
  });

  it("records approvals and rejections without applicant personal data", async () => {
    const env = setup();
    const a = await submit(env, { contact: "approved@example.com", fullName: "Approved Person" });
    const r = await submit(env, { contact: "+966500000002", fullName: "Rejected Person" });
    await env.service.review({ action: "approve", requestId: a.id, role: "worker" }, ADMIN);
    await env.service.review({ action: "reject", requestId: r.id }, ADMIN);

    const { items } = await env.store.query({ page: 1, pageSize: 50 });
    assert.deepEqual(items.map((i) => i.action).sort(), ["approval.approved", "approval.rejected"]);
    const rejected = items.find((i) => i.action === "approval.rejected")!;
    assert.equal(rejected.entityId, r.id);
    assert.equal(rejected.actorUserId, ADMIN.id);
    assert.equal(rejected.actorRole, "Admin");
    const serialized = JSON.stringify(items);
    for (const pii of [r.username, "Rejected Person", "966500000002", a.username, "approved@example.com", "Approved Person", PASSWORD, "$2"]) {
      assert.equal(serialized.includes(pii), false, `audit contains ${pii}`);
    }
    assert.deepEqual(env.errors, []);
  });

  it("a failing audit store does not hide a completed decision", async () => {
    const env = setup();
    const request = await submit(env);
    const failing = createRegistrationService({
      repository: env.repository,
      accounts: env.accounts,
      hashPassword: (password) => bcrypt.hash(password, 4),
      audit: async () => {
        throw new Error("store down");
      },
      onError: (source) => env.errors.push(source),
    });
    assert.deepEqual(await failing.review({ action: "reject", requestId: request.id }, ADMIN), { ok: true, outcome: "rejected" });
    assert.deepEqual(env.errors, ["audit"]);
  });
});
