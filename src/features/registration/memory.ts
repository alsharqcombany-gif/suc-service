import { randomUUID } from "node:crypto";
import { loginEmailByName } from "../auth/login-name";
import type { Locale } from "../../i18n/config";
import { resolveRoleFromAppMetadata } from "../auth/permissions";
import type { AccountGateway, ClaimedRegistrationRequest, RegistrationRepository, StoredRegistrationRequest } from "./service";

/**
 * In-memory adapters for tests. Each state change runs synchronously (no
 * `await` between its check and its write), mirroring the single conditional
 * SQL statement used by the Supabase adapter, so concurrency tests exercise the
 * same guarantees.
 */

type Row = {
  -readonly [K in keyof StoredRegistrationRequest]: StoredRegistrationRequest[K];
} & { passwordHash: string; deviceTokenHash: string | null; termsVersion: string | null; claimedBy: string | null; claimedAt: Date | null };

type Handoff = { outcome: "approved" | "rejected"; userId: string | null; expiresAt: Date; consumedAt: Date | null };

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export class InMemoryRegistrationRepository implements RegistrationRepository {
  readonly rows = new Map<string, Row>();
  readonly handoffs = new Map<string, Handoff>();
  failNextDecision = false;
  readonly #rateLimits = new Map<string, { start: number; hits: number }>();
  failNextInsert = false;
  #nextEmployeeId = 1001;
  constructor(private readonly clock: () => Date = () => new Date()) {}

  async insert(input: Parameters<RegistrationRepository["insert"]>[0]) {
    await tick();
    if (this.failNextInsert) {
      this.failNextInsert = false;
      throw new Error("insert failed");
    }
    const rows = [...this.rows.values()];
    if (rows.some((row) => (input.email !== null && row.email === input.email) || (input.phone !== null && row.phone === input.phone))) return { status: "duplicate" as const };
    const id = randomUUID();
    const username = `emp${this.#nextEmployeeId++}`;
    this.rows.set(id, {
      id,
      status: "pending",
      fullName: input.fullName,
      username,
      email: input.email,
      phone: input.phone,
      passwordHash: input.passwordHash,
      deviceTokenHash: input.deviceTokenHash,
      termsVersion: input.termsVersion,
      requestedRole: input.requestedRole,
      locale: input.locale,
      createdAt: input.now.toISOString(),
      claimedBy: null,
      claimedAt: null,
    });
    return { status: "created" as const, username };
  }

  async listOpen() {
    await tick();
    return [...this.rows.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((row): StoredRegistrationRequest => ({
        id: row.id,
        status: row.status,
        fullName: row.fullName,
        username: row.username,
        email: row.email,
        phone: row.phone,
        requestedRole: row.requestedRole,
        locale: row.locale,
        createdAt: row.createdAt,
      }));
  }

  async claim(id: string, reviewerId: string, now: Date, staleBefore: Date): Promise<ClaimedRegistrationRequest | null> {
    await tick();
    const row = this.rows.get(id);
    if (!row) return null;
    const claimable = row.status === "pending" || (row.status === "approving" && row.claimedAt !== null && row.claimedAt < staleBefore);
    if (!claimable) return null;
    row.status = "approving";
    row.claimedBy = reviewerId;
    row.claimedAt = now;
    return { ...row };
  }

  async release(id: string, reviewerId: string) {
    await tick();
    const row = this.rows.get(id);
    if (row && row.status === "approving" && row.claimedBy === reviewerId) {
      row.status = "pending";
      row.claimedBy = null;
      row.claimedAt = null;
    }
  }

  async deleteClaimed(id: string, reviewerId: string) {
    await tick();
    const row = this.rows.get(id);
    if (row && row.status === "approving" && row.claimedBy === reviewerId) this.rows.delete(id);
  }

  async deletePending(id: string) {
    await tick();
    const row = this.rows.get(id);
    if (!row || row.status !== "pending") return null;
    this.rows.delete(id);
    return { deviceTokenHash: row.deviceTokenHash };
  }

  async recordDecision(input: Parameters<RegistrationRepository["recordDecision"]>[0]) {
    await tick();
    if (this.failNextDecision) {
      this.failNextDecision = false;
      throw new Error("decision failed");
    }
    if (this.handoffs.has(input.tokenHash)) throw new Error("duplicate handoff");
    this.handoffs.set(input.tokenHash, { outcome: input.outcome, userId: input.userId, expiresAt: input.expiresAt, consumedAt: null });
  }

  async deviceStatus(tokenHash: string, now: Date) {
    await tick();
    const handoff = this.handoffs.get(tokenHash);
    if (handoff && handoff.expiresAt > now) {
      if (handoff.outcome === "rejected") return "rejected" as const;
      if (handoff.consumedAt === null) return "approved" as const;
      return "none" as const;
    }
    return [...this.rows.values()].some((row) => row.deviceTokenHash === tokenHash) ? ("pending" as const) : ("none" as const);
  }

  async consumeApproval(tokenHash: string, now: Date) {
    await tick();
    const handoff = this.handoffs.get(tokenHash);
    if (!handoff || handoff.outcome !== "approved" || handoff.consumedAt !== null || handoff.expiresAt <= now) return null;
    handoff.consumedAt = now;
    return handoff.userId;
  }

  async deleteRejection(tokenHash: string) {
    await tick();
    if (this.handoffs.get(tokenHash)?.outcome === "rejected") this.handoffs.delete(tokenHash);
  }

  async rateLimitHit(bucket: string, limit: number, windowSeconds: number) {
    await tick();
    const now = this.clock().getTime();
    const entry = this.#rateLimits.get(bucket);
    if (!entry || entry.start < now - windowSeconds * 1000) {
      this.#rateLimits.set(bucket, { start: now, hits: 1 });
      return limit >= 1;
    }
    entry.hits += 1;
    return entry.hits <= limit;
  }
}

type FakeUser = { id: string; email: string; passwordHash: string; appMetadata: Record<string, unknown>; userMetadata: Record<string, unknown> };

/** Fake identity provider with a unique-email constraint, like `auth.users`. */
export class InMemoryAccountGateway implements AccountGateway {
  readonly users = new Map<string, FakeUser>();
  failNextCreate = false;
  failNextWelcome = false;
  readonly welcomes: { userId: string; fullName: string }[] = [];

  constructor(private readonly verifyPassword: (password: string, hash: string) => boolean) {}

  async usernameTaken(username: string) {
    await tick();
    return [...this.users.values()].some((user) => user.appMetadata.username === username);
  }

  async emailHasAccount(email: string) {
    await tick();
    return [...this.users.values()].some((user) => user.email === email);
  }

  async phoneHasAccount(phone: string) {
    await tick();
    return [...this.users.values()].some((user) => user.appMetadata.contact_phone === phone);
  }

  async createAccount(input: { authEmail: string; passwordHash: string; fullName: string; locale: Locale; appMetadata: Record<string, unknown> }) {
    // Network latency: lets concurrent approvals interleave here.
    await tick();
    await tick();
    if (this.failNextCreate) {
      this.failNextCreate = false;
      return { ok: false as const, reason: "failed" as const };
    }
    if ([...this.users.values()].some((user) => user.email === input.authEmail)) return { ok: false as const, reason: "exists" as const };
    const id = randomUUID();
    this.users.set(id, { id, email: input.authEmail, passwordHash: input.passwordHash, appMetadata: { ...input.appMetadata }, userMetadata: { full_name: input.fullName, locale: input.locale } });
    return { ok: true as const, userId: id };
  }

  async welcome(userId: string, fullName: string) {
    await tick();
    if (this.failNextWelcome) {
      this.failNextWelcome = false;
      throw new Error("welcome failed");
    }
    this.welcomes.push({ userId, fullName });
  }

  /**
   * Mirrors signIn(): the identifier is resolved like `lookupLoginEmail` (username, then email, then
   * contact phone, then the name when only one account has it), then the password is checked.
   */
  signIn(identifier: string, phone: string | null, password: string) {
    const users = [...this.users.values()];
    const id = identifier.toLowerCase();
    const named = phone ? null : loginEmailByName(users.map((u) => ({ email: u.email, app_metadata: { ...u.appMetadata, full_name: u.userMetadata.full_name } })), identifier);
    const user =
      users.find((u) => u.appMetadata.username === id) ?? users.find((u) => u.email === id) ?? (phone ? users.find((u) => u.appMetadata.contact_phone === phone) : users.find((u) => u.email === named));
    if (!user || !this.verifyPassword(password, user.passwordHash)) return { authenticated: false as const };
    return { authenticated: true as const, role: resolveRoleFromAppMetadata(user.appMetadata) };
  }
}
