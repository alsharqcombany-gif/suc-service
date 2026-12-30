import { TERMS_VERSION } from "../terms/content";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";
import { InMemoryAccountGateway, InMemoryRegistrationRepository } from "./memory";
import { createRegistrationService, type Reviewer } from "./service";
import { APPROVAL_HANDOFF_TTL_MS, deviceTokenHash, newDeviceToken, REJECTION_NOTICE_TTL_MS } from "./device";

const ADMIN: Reviewer = { id: "11111111-1111-4111-8111-111111111111", role: "admin" };
const PASSWORD = "longenough1";
const form = { fullName: "Sara Ahmed", contact: "sara@example.com", password: PASSWORD, confirmPassword: PASSWORD, requestedRole: "worker", terms: TERMS_VERSION, locale: "en" };

function setup() {
  let now = new Date("2026-12-08T10:00:00Z");
  const clock = () => now;
  const repository = new InMemoryRegistrationRepository(clock);
  const accounts = new InMemoryAccountGateway((password, hash) => bcrypt.compareSync(password, hash));
  const errors: string[] = [];
  const service = createRegistrationService({
    repository,
    accounts,
    hashPassword: (password) => bcrypt.hash(password, 4),
    clock,
    audit: async () => {},
    onError: (source) => errors.push(source),
  });
  return { service, repository, accounts, errors, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

/** Submits from a "device" and returns its token hash and the queued request id. */
async function submitFromDevice(env: ReturnType<typeof setup>, contact = form.contact) {
  const hash = deviceTokenHash(newDeviceToken())!;
  const result = await env.service.submit({ ...form, contact }, { ip: null }, { tokenHash: hash });
  assert.ok(result.ok && result.username);
  const request = (await env.service.listPending()).find((r) => r.username === result.username)!;
  return { hash, requestId: request.id };
}

describe("device token", () => {
  it("is 32 random bytes; only well-formed tokens are hashed", () => {
    const a = newDeviceToken();
    const b = newDeviceToken();
    assert.notEqual(a, b);
    assert.match(deviceTokenHash(a)!, /^[0-9a-f]{64}$/);
    assert.equal(deviceTokenHash(a), deviceTokenHash(a));
    for (const bad of [undefined, null, "", "short", `${a}x`, `${a.slice(0, 42)}!`, "a".repeat(64)]) assert.equal(deviceTokenHash(bad), null, String(bad));
  });
});

describe("pending registration on the applicant's device", () => {
  it("stays pending until a decision, across any number of checks", async () => {
    const env = setup();
    const { hash } = await submitFromDevice(env);
    for (let i = 0; i < 3; i++) assert.equal(await env.service.deviceStatus(hash), "pending");
    env.advance(5 * 24 * 60 * 60 * 1000);
    assert.equal(await env.service.deviceStatus(hash), "pending");
    assert.equal(await env.service.consumeApproval(hash), null, "nothing to consume before approval");
  });

  it("approval signs in exactly once, for the approved account only", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    const other = await submitFromDevice(env, "other@example.com");
    assert.deepEqual(await env.service.review({ action: "approve", requestId, role: "driver" }, ADMIN), { ok: true, outcome: "approved" });

    assert.equal(await env.service.deviceStatus(hash), "approved");
    assert.equal(await env.service.deviceStatus(other.hash), "pending", "another device is unaffected");
    const userId = await env.service.consumeApproval(hash);
    const account = [...env.accounts.users.values()][0];
    assert.equal(userId, account.id);
    assert.equal(account.appMetadata.role, "driver");

    assert.equal(await env.service.consumeApproval(hash), null, "single use");
    assert.equal(await env.service.deviceStatus(hash), "none", "afterwards normal sign-in applies");
    assert.equal(await env.service.consumeApproval(deviceTokenHash(newDeviceToken())!), null, "an unknown token gets nothing");
  });

  it("concurrent checks (several tabs) consume the approval once", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    await env.service.review({ action: "approve", requestId, role: "worker" }, ADMIN);
    const results = await Promise.all([1, 2, 3, 4].map(() => env.service.consumeApproval(hash)));
    assert.equal(results.filter((id) => id !== null).length, 1);
  });

  it("an approval expires if the device does not come back in time", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    await env.service.review({ action: "approve", requestId, role: "worker" }, ADMIN);
    env.advance(APPROVAL_HANDOFF_TTL_MS);
    assert.equal(await env.service.deviceStatus(hash), "none");
    assert.equal(await env.service.consumeApproval(hash), null);
  });

  it("rejection is reported, never signs in, and disappears once acknowledged", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    assert.deepEqual(await env.service.review({ action: "reject", requestId }, ADMIN), { ok: true, outcome: "rejected" });
    assert.equal(env.repository.rows.size, 0, "the request and its personal data are deleted");
    assert.equal(await env.service.deviceStatus(hash), "rejected");
    assert.equal(await env.service.consumeApproval(hash), null);
    assert.equal(env.accounts.users.size, 0);
    await env.service.acknowledgeRejection(hash);
    assert.equal(await env.service.deviceStatus(hash), "none");
  });

  it("an unacknowledged rejection expires", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    await env.service.review({ action: "reject", requestId }, ADMIN);
    env.advance(REJECTION_NOTICE_TTL_MS);
    assert.equal(await env.service.deviceStatus(hash), "none");
  });

  it("acknowledging never removes an approval", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    await env.service.review({ action: "approve", requestId, role: "worker" }, ADMIN);
    await env.service.acknowledgeRejection(hash);
    assert.equal(await env.service.deviceStatus(hash), "approved");
  });

  it("approval still succeeds when the device record cannot be written (password sign-in remains)", async () => {
    const env = setup();
    const { hash, requestId } = await submitFromDevice(env);
    env.repository.failNextDecision = true;
    assert.deepEqual(await env.service.review({ action: "approve", requestId, role: "worker" }, ADMIN), { ok: true, outcome: "approved" });
    assert.deepEqual(env.errors, ["recordDecision"]);
    assert.equal(env.accounts.users.size, 1);
    assert.equal(await env.service.deviceStatus(hash), "none");
  });

  it("requests submitted without a device record no decision", async () => {
    const env = setup();
    const result = await env.service.submit(form, { ip: null });
    assert.ok(result.ok);
    const request = (await env.service.listPending())[0];
    await env.service.review({ action: "approve", requestId: request.id, role: "worker" }, ADMIN);
    assert.equal(env.repository.handoffs.size, 0);
  });
});
