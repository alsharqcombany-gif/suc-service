import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SYSTEM_ROLES, type SystemRole } from "../../lib/roles";
import { AUDIT_ACTIONS, type AuditAction, type AuditActionDefinition } from "./catalog";
import { computeChanges } from "./diff";
import { auditRecordsToCsv, csvCell } from "./export";
import { verifyRecordIntegrity } from "./integrity";
import { AuditWriteError, createAuditLogger, type AuditFailureReport } from "./logger";
import { AuditAccessDeniedError, createAuditReader, detectSuspiciousActivity } from "./reader";
import { redactMetadata, redactString } from "./redaction";
import { getAuditRequestContext, normalizeIp, parseUserAgent, trustedProxyCountFromEnv } from "./request-context";
import { InMemoryAuditStore, type AuditStore } from "./store";
import type { AuditActor, AuditEventInput, AuditRecord } from "./types";
import { AuditValidationError, validateAuditQuery } from "./validation";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function setup(overrides: { store?: AuditStore; integrityKey?: string; fingerprintKey?: string } = {}) {
  const store = overrides.store ?? new InMemoryAuditStore();
  const failures: AuditFailureReport[] = [];
  let tick = 0;
  let seq = 0;
  const logger = createAuditLogger({
    store,
    integrityKey: overrides.integrityKey,
    fingerprintKey: overrides.fingerprintKey,
    onFailure: (report) => failures.push(report),
    clock: () => new Date(Date.UTC(2026, 11, 3, 10, 0, tick++)),
    generateId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
  });
  const reader = createAuditReader({ store, logger });
  return { store, logger, reader, failures };
}

const user = (role: SystemRole, userId = `u-${role.replace(/\W/g, "").toLowerCase()}`): AuditActor => ({
  type: "user",
  userId,
  role,
});
const admin = { actor: user("Admin", "admin-1") };

async function recorded(logger: ReturnType<typeof setup>["logger"], input: AuditEventInput): Promise<AuditRecord> {
  const result = await logger.record(input);
  assert.ok(result.status === "recorded" || result.status === "duplicate", `expected record, got ${result.status}`);
  return result.record;
}

describe("authentication events", () => {
  it("records a successful login with UTC time, IP, and device details", async () => {
    const { logger } = setup();
    const headers = new Headers({ "x-forwarded-for": "10.0.0.9, 203.0.113.7", "user-agent": CHROME_UA, "x-request-id": "req-1" });
    const record = await recorded(logger, {
      action: "auth.login.succeeded",
      actor: user("Driver"),
      outcome: "success",
      entity: { type: "session", id: "sess-ref-1" },
      request: getAuditRequestContext(headers, { trustedProxyCount: 1 }),
    });
    assert.equal(record.category, "authentication");
    assert.equal(record.actorRole, "Driver");
    assert.match(record.occurredAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(record.ipAddress, "203.0.113.7", "rightmost trusted hop, not the client-supplied first entry");
    assert.deepEqual(record.device, { browser: "Chrome", os: "Windows", deviceType: "desktop" });
    assert.equal(record.requestId, "req-1");
    assert.equal(record.failureReason, null);
  });

  it("records failed logins without storing the attempted identifier", async () => {
    const { logger } = setup({ fingerprintKey: "fp-key" });
    const record = await recorded(logger, {
      action: "auth.login.failed",
      actor: { type: "anonymous", attemptedIdentifier: "Someone@Example.com" },
      outcome: "failure",
      failureReason: "invalid_credentials",
      failureDetail: "rejected token=abc123secret for ops@example.com",
      metadata: { password: "hunter2", attempts: 3 },
    });
    assert.equal(record.failureDetail, "rejected token=[REDACTED] for [REDACTED_EMAIL]");
    assert.equal(record.outcome, "failure");
    assert.equal(record.failureReason, "invalid_credentials");
    assert.match(record.identifierFingerprint ?? "", /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(record).toLowerCase().includes("someone@example.com"));
    assert.ok(!JSON.stringify(record).includes("hunter2"));

    const again = await recorded(logger, {
      action: "auth.login.failed",
      actor: { type: "anonymous", attemptedIdentifier: " someone@example.com " },
      outcome: "failure",
      failureReason: "invalid_credentials",
    });
    assert.equal(again.identifierFingerprint, record.identifierFingerprint, "same account groups together");
  });

  it("drops the attempted identifier when no fingerprint key is configured", async () => {
    const { logger } = setup();
    const record = await recorded(logger, {
      action: "auth.login.failed",
      actor: { type: "anonymous", attemptedIdentifier: "driver7" },
      outcome: "failure",
      failureReason: "unknown_account",
    });
    assert.equal(record.identifierFingerprint, null);
    assert.ok(!JSON.stringify(record).includes("driver7"));
  });

  it("records session expiry, lockout, and password events from system or user actors", async () => {
    const { logger } = setup();
    const events: AuditEventInput[] = [
      { action: "auth.session.expired", actor: { type: "system", component: "session-sweeper" }, outcome: "success", entity: { type: "session", id: "s1" } },
      { action: "auth.account.locked", actor: { type: "system", component: "auth" }, outcome: "success", entity: { type: "user", id: "u1" }, metadata: { failedAttempts: 5 } },
      { action: "auth.password.changed", actor: user("Worker", "u1"), outcome: "success", entity: { type: "user", id: "u1" }, changes: { before: { password: "old" }, after: { password: "new" } } },
      { action: "auth.password.reset_requested", actor: { type: "anonymous" }, outcome: "success" },
      { action: "auth.account.deactivated", actor: user("Admin"), outcome: "success", entity: { type: "user", id: "u2" }, changes: { before: { active: true }, after: { active: false } } },
      { action: "auth.logout", actor: user("Worker", "u1"), outcome: "success" },
    ];
    for (const event of events) await recorded(logger, event);
    const pw = await recorded(logger, events[2]);
    assert.deepEqual(pw.changes, [{ field: "password", before: "[REDACTED]", after: "[REDACTED]" }]);
  });
});

describe("validation", () => {
  it("rejects unknown actions, invalid roles, and inconsistent outcomes (fail closed)", async () => {
    const { logger, failures } = setup();
    const bad: unknown[] = [
      { action: "card.hacked", actor: user("Admin"), outcome: "success" },
      { action: "auth.logout", actor: { type: "user", userId: "x", role: "Superuser" }, outcome: "success" },
      { action: "auth.login.failed", actor: { type: "anonymous" }, outcome: "success" },
      { action: "auth.login.failed", actor: { type: "anonymous" }, outcome: "failure" },
      { action: "maintenance_card.created", actor: user("Admin"), outcome: "success" },
      { action: "maintenance_card.created", actor: user("Admin"), outcome: "success", entity: { type: "vehicle", id: "v1" } },
      { action: "record.updated", actor: user("Admin"), outcome: "success", entity: { type: "user", id: "bad id with spaces" } },
    ];
    for (const input of bad) {
      await assert.rejects(logger.record(input as AuditEventInput), (err: unknown) => {
        assert.ok(err instanceof AuditWriteError);
        assert.ok(err.cause instanceof AuditValidationError);
        return true;
      });
    }
    assert.equal(failures.length, bad.length, "every failure is reported, none silently");
    assert.equal(logger.health().failures, bad.length);
  });

  it("validates dashboard query filters", () => {
    assert.deepEqual(validateAuditQuery({}), { page: 1, pageSize: 25, actions: undefined, categories: undefined, severities: undefined, from: undefined, to: undefined });
    assert.throws(() => validateAuditQuery({ pageSize: 1000 }), AuditValidationError);
    assert.throws(() => validateAuditQuery({ actorRole: "Root" }), AuditValidationError);
    assert.throws(() => validateAuditQuery({ actions: "auth.logout,drop.table" }), AuditValidationError);
    assert.throws(() => validateAuditQuery({ from: "2026-12-05", to: "2026-12-01" }), AuditValidationError);
    const q = validateAuditQuery({ actorRole: "Worker", categories: "business", from: "2026-12-01" });
    assert.equal(q.actorRole, "Worker");
    assert.deepEqual(q.categories, ["business"]);
    assert.equal(q.from, "2026-12-01T00:00:00.000Z");
  });
});

describe("business activity across all roles", () => {
  it("accepts events from every approved role", async () => {
    const { logger, store } = setup();
    assert.equal(SYSTEM_ROLES.length, 8);
    for (const role of SYSTEM_ROLES) {
      await recorded(logger, { action: "auth.login.succeeded", actor: user(role), outcome: "success" });
    }
    for (const role of SYSTEM_ROLES) {
      const page = await store.query(validateAuditQuery({ actorRole: role }));
      assert.equal(page.total, 1, role);
    }
  });

  it("stores only changed fields for card updates, with sensitive values redacted", async () => {
    const { logger } = setup();
    const record = await recorded(logger, {
      action: "maintenance_card.cost_changed",
      actor: user("Maintenance Supervisor"),
      outcome: "success",
      entity: { type: "maintenance_card", id: "card-42" },
      changes: {
        before: { cost: { amount: 1200, currency: "SAR" }, priority: "high", title: "Brakes" },
        after: { cost: { amount: 1850, currency: "SAR" }, priority: "high", title: "Brakes" },
      },
    });
    assert.deepEqual(record.changes, [{ field: "cost.amount", before: 1200, after: 1850 }]);
  });

  it("covers supervisor reassignment, workshop, inspection, follow-up, worker, driver, and attachments", async () => {
    const { logger } = setup();
    const cases: Array<[AuditAction, SystemRole, AuditEventInput["entity"]]> = [
      ["vehicle.supervisor_reassigned", "Admin", { type: "vehicle", id: "veh-1" }],
      ["maintenance_card.workshop_changed", "Maintenance Supervisor", { type: "maintenance_card", id: "card-1" }],
      ["maintenance_card.status_changed", "Maintenance Supervisor", { type: "maintenance_card", id: "card-1" }],
      ["inspection.recorded", "Maintenance Supervisor", { type: "inspection", id: "insp-1" }],
      ["followup.request_created", "Follow-up Department", { type: "followup_request", id: "fr-1" }],
      ["followup.response_recorded", "Maintenance Supervisor", { type: "followup_request", id: "fr-1" }],
      ["maintenance_task.completed", "Worker", { type: "maintenance_task", id: "task-1" }],
      ["vehicle.issue_reported", "Driver", { type: "vehicle", id: "veh-1" }],
      ["attachment.uploaded", "Worker", { type: "attachment", id: "att-1" }],
      ["attachment.deleted", "Maintenance Supervisor", { type: "attachment", id: "att-1" }],
    ];
    for (const [action, role, entity] of cases) {
      const record = await recorded(logger, { action, actor: user(role), outcome: "success", entity });
      assert.equal(record.category, "business");
    }
  });

  it("every catalog action can be recorded with a valid shape", async () => {
    const { logger } = setup();
    for (const [action, definition] of Object.entries(AUDIT_ACTIONS) as Array<[string, AuditActionDefinition]>) {
      const outcome = definition.outcome === "failure" ? "failure" : "success";
      const entityType = definition.entityTypes?.[0] ?? "user";
      const result = await logger.record({
        action: action as AuditAction,
        actor: user("Admin"),
        outcome,
        failureReason: outcome === "failure" ? "other" : undefined,
        entity: definition.entity === "none" ? undefined : { type: entityType, id: "e-1" },
      });
      assert.equal(result.status, "recorded", action);
    }
  });
});

describe("integrity, append-only storage, and duplicates", () => {
  it("prevents duplicate events with the same idempotency key", async () => {
    const { logger, store } = setup();
    const input: AuditEventInput = {
      action: "approval.approved",
      actor: user("Follow-up Department"),
      outcome: "success",
      entity: { type: "approval", id: "ap-1" },
      idempotencyKey: "approval:ap-1:approve",
    };
    const first = await logger.record(input);
    const second = await logger.record(input);
    assert.equal(first.status, "recorded");
    assert.equal(second.status, "duplicate");
    assert.equal((await store.query(validateAuditQuery({}))).total, 1);
  });

  it("store exposes no update/delete and returned records cannot change history", async () => {
    const { logger, store } = setup();
    const record = await recorded(logger, { action: "auth.logout", actor: user("Driver"), outcome: "success" });
    assert.equal("update" in store, false);
    assert.equal("delete" in store, false);
    record.action = "auth.login.succeeded";
    (record as { outcome: string }).outcome = "failure";
    const stored = await store.getById(record.id);
    assert.equal(stored?.action, "auth.logout");
    assert.equal(stored?.outcome, "success");
  });

  it("detects tampering through the integrity hash", async () => {
    const { logger } = setup({ integrityKey: "integrity-key" });
    const record = await recorded(logger, {
      action: "user.role_changed",
      actor: user("Admin"),
      outcome: "success",
      entity: { type: "user", id: "u9" },
      changes: { before: { role: "Worker" }, after: { role: "Maintenance Supervisor" } },
    });
    assert.equal(record.integrityAlgorithm, "hmac-sha256");
    assert.equal(verifyRecordIntegrity(record, "integrity-key"), true);
    assert.equal(verifyRecordIntegrity({ ...record, actorUserId: "someone-else" }, "integrity-key"), false);
    assert.equal(verifyRecordIntegrity(record, "wrong-key"), false);
    assert.equal(verifyRecordIntegrity(record), false);
  });

  it("reports storage failures, rethrowing for fail-closed actions only", async () => {
    const broken: AuditStore = {
      append: async () => {
        throw new Error("db down");
      },
      getById: async () => null,
      query: async () => ({ items: [], total: 0, page: 1, pageSize: 25 }),
    };
    const { logger, failures } = setup({ store: broken });
    await assert.rejects(
      logger.record({ action: "maintenance_card.status_changed", actor: user("Maintenance Supervisor"), outcome: "success", entity: { type: "maintenance_card", id: "c1" } }),
      AuditWriteError,
    );
    const soft = await logger.record({ action: "auth.login.failed", actor: { type: "anonymous" }, outcome: "failure", failureReason: "invalid_credentials" });
    assert.equal(soft.status, "failed");
    assert.equal(failures.length, 2);
    assert.deepEqual(failures.map((f) => f.failClosed), [true, false]);
    assert.ok(failures.every((f) => !JSON.stringify(f).includes("password")));
  });

  it("passes the caller's transaction to the store", async () => {
    const seen: unknown[] = [];
    const inner = new InMemoryAuditStore();
    const store: AuditStore<{ id: string }> = {
      append: async (record, tx) => {
        seen.push(tx);
        return inner.append(record);
      },
      getById: (id) => inner.getById(id),
      query: (q) => inner.query(q),
    };
    const logger = createAuditLogger({ store, onFailure: () => {} });
    await logger.record({ action: "vehicle.assigned", actor: user("Admin"), outcome: "success", entity: { type: "vehicle", id: "v1" } }, { tx: { id: "tx-1" } });
    assert.deepEqual(seen, [{ id: "tx-1" }]);
  });
});

describe("sensitive data protection", () => {
  it("redacts secrets and personal data from metadata", () => {
    const meta = redactMetadata({
      password: "p@ss",
      newPassword: "x",
      accessToken: "abc",
      refresh_token: "def",
      sessionId: "s",
      Authorization: "Bearer zzz",
      apiKey: "k",
      nationalId: "1234567890",
      iban: "SA0380000000608010167519",
      note: "call +966 55 123 4567 or mail a.b@example.sa",
      url: "https://x.test/cb?token=SECRET123&ok=1",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_part",
      date: "2026-12-03",
      cardId: "123e4567-e89b-12d3-a456-426614174000",
      amount: 1850,
      __proto__: { polluted: true },
    }) as Record<string, unknown>;
    const text = JSON.stringify(meta);
    for (const secret of ["p@ss", "abc", "def", "zzz", "1234567890", "SA038", "55 123", "a.b@example.sa", "SECRET123", "eyJhbGci"]) {
      assert.ok(!text.includes(secret), `leaked ${secret}`);
    }
    assert.equal(meta.date, "2026-12-03");
    assert.equal(meta.cardId, "123e4567-e89b-12d3-a456-426614174000");
    assert.equal(meta.amount, 1850);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it("redacts sensitive nested fields in before/after diffs", () => {
    const changes = computeChanges({ profile: { phone: "0551234567", name: "A" }, credentials: { pin: "1" } }, { profile: { phone: "0559999999", name: "A" }, credentials: { pin: "2" } });
    const text = JSON.stringify(changes);
    assert.ok(!text.includes("0551234567") && !text.includes("0559999999"));
    assert.ok(changes?.some((c) => c.field === "credentials" && c.after === "[REDACTED]"));
  });

  it("bounds free-text details and strips control characters", () => {
    const out = redactString(`line\u0000break ${"x".repeat(1000)}`, 50);
    assert.ok(out.length <= 51);
    assert.ok(!out.includes("\u0000"));
  });

  it("rejects spoofed or invalid IPs and parses common devices", () => {
    assert.equal(normalizeIp("not-an-ip"), null);
    assert.equal(normalizeIp("::ffff:192.0.2.1"), "192.0.2.1");
    assert.equal(normalizeIp("192.0.2.1:443"), "192.0.2.1");
    assert.equal(getAuditRequestContext(new Headers({ "x-forwarded-for": "1.2.3.4" }), { trustedProxyCount: 0 }).ipAddress, null);
    // QA-SEC-01: with no proxy configured, a client-supplied header is ignored.
    assert.equal(trustedProxyCountFromEnv(undefined), 0);
    assert.equal(trustedProxyCountFromEnv("1"), 1);
    assert.equal(trustedProxyCountFromEnv("9"), 5);
    assert.equal(trustedProxyCountFromEnv("one"), 0);
    assert.equal(trustedProxyCountFromEnv("-1"), 0);
    assert.equal(getAuditRequestContext(new Headers({ "x-forwarded-for": "203.0.113.150" }), { trustedProxyCount: trustedProxyCountFromEnv(undefined) }).ipAddress, null);
    assert.equal(parseUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1")?.deviceType, "mobile");
  });
});

describe("restricted (Admin and Developer) access to audit logs", () => {
  async function seed(logger: ReturnType<typeof setup>["logger"]) {
    for (let i = 0; i < 6; i += 1) {
      await recorded(logger, { action: "auth.login.failed", actor: { type: "anonymous" }, outcome: "failure", failureReason: "invalid_credentials", request: { ipAddress: "198.51.100.4" } });
    }
    await recorded(logger, { action: "auth.login.succeeded", actor: user("Worker", "w1"), outcome: "success" });
    await recorded(logger, { action: "maintenance_card.created", actor: user("Maintenance Supervisor", "s1"), outcome: "success", entity: { type: "maintenance_card", id: "c1" } });
  }

  it("lets the protected Developer role read and export audit logs", async () => {
    const { logger, reader } = setup();
    await seed(logger);
    const viewer = { actor: user("Developer", "dev-1") };
    assert.ok((await reader.search(viewer, {})).total > 0);
    assert.ok((await reader.exportCsv(viewer, {})).rowCount > 0);
  });

  it("records Developer privileged access", async () => {
    const { logger } = setup();
    const record = await recorded(logger, { action: "security.privileged_access", actor: user("Developer", "dev-1"), outcome: "success", metadata: { permission: "dashboard:worker" } });
    assert.equal(record.category, "security");
    assert.equal(record.actorRole, "Developer");
  });

  it("denies every role other than Admin and Developer and records the attempt", async () => {
    const { logger, reader, store } = setup();
    await seed(logger);
    for (const role of SYSTEM_ROLES.filter((r) => r !== "Admin" && r !== "Developer")) {
      const viewer = { actor: user(role) };
      await assert.rejects(reader.search(viewer, {}), AuditAccessDeniedError);
      await assert.rejects(reader.exportCsv(viewer, {}), AuditAccessDeniedError);
      await assert.rejects(reader.getEvent(viewer, "x"), AuditAccessDeniedError);
    }
    await assert.rejects(reader.search({ actor: { type: "anonymous" } }, {}), AuditAccessDeniedError);
    const denied = await store.query(validateAuditQuery({ actions: "security.access_denied" }));
    // 6 business roles (Applications Department since 2026-12-22) × 3 reads, plus the anonymous attempt.
    assert.equal(denied.total, 19);
  });

  it("lets Admin search, filter, view details, and audits each view", async () => {
    const { logger, reader, store } = setup();
    await seed(logger);
    const failed = await reader.failedLogins(admin, {});
    assert.equal(failed.total, 6);
    const history = await reader.loginHistory(admin, { pageSize: 3 });
    assert.equal(history.items.length, 3);
    assert.equal(history.total, 7);
    const business = await reader.search(admin, { categories: "business" });
    assert.equal(business.total, 1);
    const detail = await reader.getEvent(admin, business.items[0].id);
    assert.equal(detail?.entityId, "c1");
    const views = await store.query(validateAuditQuery({ actions: "audit.logs_viewed" }));
    assert.equal(views.total, 4);
    assert.ok(views.items.every((r) => r.actorUserId === "admin-1"));
  });

  it("flags suspicious activity", async () => {
    const { logger, reader } = setup();
    await seed(logger);
    const indicators = await reader.suspiciousActivity(admin, { from: "2026-12-01T00:00:00Z" });
    assert.deepEqual(
      indicators.map((i) => [i.kind, i.key, i.count]),
      [],
      "6 anonymous failures from one IP stay under the per-IP threshold of 10",
    );
    const strict = detectSuspiciousActivity(
      (await reader.failedLogins(admin, {})).items,
      { failedLoginsPerAccount: 5, failedLoginsPerIp: 5, accessDeniedPerUser: 3 },
    );
    assert.deepEqual(strict.map((i) => [i.kind, i.key, i.count]), [["failed_logins_from_ip", "198.51.100.4", 6]]);
  });

  it("exports CSV safely and audits the export (fail closed)", async () => {
    const { logger, reader, store } = setup();
    await seed(logger);
    await recorded(logger, { action: "record.updated", actor: user("Admin"), outcome: "success", entity: { type: "user", id: "u1" }, metadata: { note: "=HYPERLINK(\"http://evil\")" } });
    const { csv, rowCount, truncated } = await reader.exportCsv(admin, {});
    assert.equal(rowCount, 9);
    assert.equal(truncated, false);
    assert.ok(csv.startsWith("﻿id,occurred_at_utc"));
    const exports = await store.query(validateAuditQuery({ actions: "audit.logs_exported" }));
    assert.equal(exports.total, 1);
    assert.equal(csvCell("=1+1"), "\"'=1+1\"");
    assert.equal(csvCell("-2"), "\"'-2\"");
    assert.equal(auditRecordsToCsv([]).split("\r\n").length, 2);
  });
});
