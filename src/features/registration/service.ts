import type { AuditEventInput } from "../audit/types";
import { ROLE_BY_KEY, type SystemRoleKey } from "../../lib/roles";
import type { RequestableRole } from "../auth/accounts";
import type { Locale } from "../../i18n/config";
import { TERMS_VERSION } from "../terms/content";
import {
  APPROVAL_CLAIM_TTL_MS,
  approvedAppMetadata,
  authEmailFor,
  RATE_LIMITS,
  rateLimitBucket,
  validateRegistrationInput,
  type RegistrationDecision,
  type RegistrationFieldError,
  type RegistrationReviewError,
} from "./model";
import { APPROVAL_HANDOFF_TTL_MS, REJECTION_NOTICE_TTL_MS, type DeviceRegistrationStatus } from "./device";

/* ---------- Ports ---------- */

export type StoredRegistrationRequest = Readonly<{
  id: string;
  status: "pending" | "approving";
  fullName: string;
  username: string;
  email: string | null;
  phone: string | null;
  requestedRole: RequestableRole;
  locale: Locale;
  createdAt: string;
}>;

/** A claimed request carries the password hash and device token hash; listings never do. `termsVersion`: null when sent before the terms were asked for. */
export type ClaimedRegistrationRequest = StoredRegistrationRequest & Readonly<{ passwordHash: string; deviceTokenHash: string | null; termsVersion: string | null }>;

/**
 * Persistence for `registration_requests`. Every method that changes state must
 * be a single atomic conditional statement in the real store (UPDATE/DELETE …
 * WHERE status = …), which is what makes concurrent Admin actions safe.
 */
export interface RegistrationRepository {
  /**
   * Inserts a pending request; the store assigns the username (employee ID) and
   * returns it. "duplicate" when an open request has the email or phone.
   */
  insert(input: {
    fullName: string;
    email: string | null;
    phone: string | null;
    passwordHash: string;
    requestedRole: RequestableRole;
    locale: Locale;
    /** SHA-256 of the submitting browser's device cookie (see `device.ts`); null when none. */
    deviceTokenHash: string | null;
    /** The version of the terms agreed to, at `now`. */
    termsVersion: string;
    now: Date;
  }): Promise<{ status: "created"; username: string } | { status: "duplicate" }>;
  /** Open requests (pending or being approved), oldest first, without password hashes. */
  listOpen(): Promise<StoredRegistrationRequest[]>;
  /**
   * Atomically moves a `pending` request (or an abandoned claim older than
   * `staleBefore`) to `approving`. Exactly one concurrent caller gets the row.
   */
  claim(id: string, reviewerId: string, now: Date, staleBefore: Date): Promise<ClaimedRegistrationRequest | null>;
  /** Returns a claimed request to `pending` (approval failed before an account was created). */
  release(id: string, reviewerId: string): Promise<void>;
  /** Deletes a request claimed by this reviewer (after the account exists). */
  deleteClaimed(id: string, reviewerId: string): Promise<void>;
  /**
   * Deletes a `pending` request and returns its device token hash. Null if it
   * was not pending (missing, or being approved).
   */
  deletePending(id: string): Promise<{ deviceTokenHash: string | null } | null>;
  /** Stores the decision for the applicant's device (`registration_handoffs`; no personal data). */
  recordDecision(input: { tokenHash: string; outcome: "approved" | "rejected"; userId: string | null; now: Date; expiresAt: Date }): Promise<void>;
  /** The decision or open request for a device token hash, as of `now`. */
  deviceStatus(tokenHash: string, now: Date): Promise<DeviceRegistrationStatus>;
  /**
   * Atomically marks an unexpired, unconsumed approval as used and returns its
   * account id. Exactly one caller ever gets it; everyone else gets null.
   */
  consumeApproval(tokenHash: string, now: Date): Promise<string | null>;
  /** Removes a rejection once the applicant has seen it. */
  deleteRejection(tokenHash: string): Promise<void>;
  /** Fixed-window rate limit; true when within the limit. */
  rateLimitHit(bucket: string, limit: number, windowSeconds: number): Promise<boolean>;
}

/** The identity provider (`auth.users`). */
export interface AccountGateway {
  usernameTaken(username: string): Promise<boolean>;
  emailHasAccount(email: string): Promise<boolean>;
  phoneHasAccount(phone: string): Promise<boolean>;
  /** Creates the active account from a bcrypt hash: confirmed, so no message is sent. */
  createAccount(input: {
    authEmail: string;
    passwordHash: string;
    fullName: string;
    locale: Locale;
    appMetadata: Record<string, unknown>;
  }): Promise<{ ok: true; userId: string } | { ok: false; reason: "exists" | "failed" }>;
  /** Leaves the new account its one welcome notification, seen at the first sign-in. */
  welcome(userId: string, fullName: string): Promise<void>;
}

/** One-way password hashing (bcrypt in production). */
export type PasswordHasher = (password: string) => Promise<string>;

/** Audit sink. Callers must never pass applicant personal data. */
export type AuditSink = (event: AuditEventInput) => Promise<void>;

export type Reviewer = Readonly<{ id: string; role: SystemRoleKey }>;

export type RegistrationServiceDeps = Readonly<{
  repository: RegistrationRepository;
  accounts: AccountGateway;
  hashPassword: PasswordHasher;
  audit: AuditSink;
  clock?: () => Date;
  /** Reports unexpected internal failures (no personal data). */
  onError?: (source: string, error: unknown) => void;
}>;

/**
 * `username` is the employee ID assigned to the new request. It is null when
 * the email or phone already has an account or an open request (the response
 * is otherwise the same, so the form does not reveal them).
 */
export type SubmitResult = { ok: true; username: string | null } | { ok: false; error: RegistrationFieldError | "rateLimited" | "unavailable" };

export type ReviewResult = { ok: true; outcome: "approved" | "rejected" } | { ok: false; error: RegistrationReviewError };

export type PendingRegistration = Readonly<{
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  phone: string | null;
  requestedRole: RequestableRole;
  requestedAt: string;
  inProgress: boolean;
}>;

export function createRegistrationService(deps: RegistrationServiceDeps) {
  const clock = deps.clock ?? (() => new Date());
  const onError = deps.onError ?? (() => {});
  const { repository, accounts, audit, hashPassword } = deps;

  async function safeAudit(event: AuditEventInput) {
    try {
      await audit(event);
    } catch (error) {
      onError("audit", error);
    }
  }

  async function recordDecisionSafely(input: Parameters<RegistrationRepository["recordDecision"]>[0]) {
    try {
      await repository.recordDecision(input);
    } catch (error) {
      onError("recordDecision", error);
    }
  }

  async function withinLimit(kind: keyof typeof RATE_LIMITS, value: string) {
    return repository.rateLimitHit(rateLimitBucket(kind, value), RATE_LIMITS[kind].limit, RATE_LIMITS[kind].windowSeconds);
  }

  return {
    /**
     * Public submission. Stores the request only: no Auth user is created. The
     * database assigns the username (employee ID).
     */
    async submit(
      raw: { fullName: string; contact: string; password: string; confirmPassword: string; requestedRole: string; terms: string; locale: string },
      client: { ip: string | null },
      device: { tokenHash: string | null } = { tokenHash: null },
    ): Promise<SubmitResult> {
      const parsed = validateRegistrationInput(raw);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const input = parsed.value;

      try {
        if (client.ip && !(await withinLimit("ip", client.ip))) return { ok: false, error: "rateLimited" };
        if (input.email && !(await withinLimit("email", input.email))) return { ok: false, error: "rateLimited" };
        if (input.phone && !(await withinLimit("phone", input.phone))) return { ok: false, error: "rateLimited" };

        if (input.email && (await accounts.emailHasAccount(input.email))) return { ok: true, username: null };
        if (input.phone && (await accounts.phoneHasAccount(input.phone))) return { ok: true, username: null };

        const passwordHash = await hashPassword(input.password);
        const inserted = await repository.insert({
          fullName: input.fullName,
          email: input.email,
          phone: input.phone,
          passwordHash,
          requestedRole: input.requestedRole,
          locale: input.locale,
          deviceTokenHash: device.tokenHash,
          termsVersion: TERMS_VERSION,
          now: clock(),
        });
        return { ok: true, username: inserted.status === "created" ? inserted.username : null };
      } catch (error) {
        onError("submit", error);
        return { ok: false, error: "unavailable" };
      }
    },

    /** The Admin queue. The caller must already have authorized `accounts:review`. */
    async listPending(): Promise<PendingRegistration[]> {
      const rows = await repository.listOpen();
      return rows.map((row) => ({
        id: row.id,
        fullName: row.fullName,
        username: row.username,
        email: row.email,
        phone: row.phone,
        requestedRole: row.requestedRole,
        requestedAt: row.createdAt,
        inProgress: row.status === "approving",
      }));
    },

    /** The caller must already have authorized `accounts:review` for `reviewer`. */
    async review(decision: RegistrationDecision, reviewer: Reviewer): Promise<ReviewResult> {
      const actor = { type: "user", userId: reviewer.id, role: ROLE_BY_KEY[reviewer.role] } as const;
      const entity = { type: "approval", id: decision.requestId } as const;

      if (decision.action === "reject") {
        let deleted: { deviceTokenHash: string | null } | null;
        try {
          deleted = await repository.deletePending(decision.requestId);
        } catch (error) {
          onError("reject", error);
          return { ok: false, error: "failed" };
        }
        if (!deleted) return { ok: false, error: "notPending" };
        if (deleted.deviceTokenHash) {
          const now = clock();
          // Best effort: without it the device just stops waiting and shows the generic page.
          await recordDecisionSafely({ tokenHash: deleted.deviceTokenHash, outcome: "rejected", userId: null, now, expiresAt: new Date(now.getTime() + REJECTION_NOTICE_TTL_MS) });
        }
        // Only ids and the outcome: the applicant's personal data and password hash are gone and not copied here.
        await safeAudit({ action: "approval.rejected", actor, outcome: "success", entity, metadata: { kind: "registration_request" } });
        return { ok: true, outcome: "rejected" };
      }

      const now = clock();
      let request: ClaimedRegistrationRequest | null;
      try {
        request = await repository.claim(decision.requestId, reviewer.id, now, new Date(now.getTime() - APPROVAL_CLAIM_TTL_MS));
      } catch (error) {
        onError("claim", error);
        return { ok: false, error: "failed" };
      }
      if (!request) return { ok: false, error: "notPending" };

      const release = async () => {
        try {
          await repository.release(request.id, reviewer.id);
        } catch (error) {
          onError("release", error);
        }
      };

      let userId: string;
      try {
        if (await accounts.usernameTaken(request.username)) {
          await release();
          return { ok: false, error: "accountExists" };
        }
        const created = await accounts.createAccount({
          authEmail: authEmailFor(request.username, request.email),
          passwordHash: request.passwordHash,
          fullName: request.fullName,
          locale: request.locale,
          appMetadata: approvedAppMetadata({ role: decision.role, username: request.username, phone: request.phone, reviewerId: reviewer.id, now, terms: request.termsVersion ? { version: request.termsVersion, at: request.createdAt } : null }),
        });
        if (!created.ok) {
          await release();
          return { ok: false, error: created.reason === "exists" ? "accountExists" : "failed" };
        }
        userId = created.userId;
      } catch (error) {
        onError("createAccount", error);
        await release();
        return { ok: false, error: "failed" };
      }

      // Only here, right after the account was created, so it is sent once. Best effort: never undoes an approval.
      try {
        await accounts.welcome(userId, request.fullName);
      } catch (error) {
        onError("welcome", error);
      }

      // Before the request row is deleted, so the device always finds one or the other.
      // Best effort: without it the applicant signs in normally with their password.
      if (request.deviceTokenHash) {
        await recordDecisionSafely({ tokenHash: request.deviceTokenHash, outcome: "approved", userId, now, expiresAt: new Date(now.getTime() + APPROVAL_HANDOFF_TTL_MS) });
      }

      try {
        // Removes the personal data and the password hash from the queue.
        await repository.deleteClaimed(request.id, reviewer.id);
      } catch (error) {
        // The account exists and is correct; a leftover claimed row is harmless
        // (re-approval fails with accountExists) and can be rejected.
        onError("deleteClaimed", error);
      }

      await safeAudit({
        action: "approval.approved",
        actor,
        outcome: "success",
        entity,
        changes: { before: null, after: { assignedRole: decision.role } },
        metadata: { kind: "registration_request", userId },
      });
      return { ok: true, outcome: "approved" };
    },

    /* ---------- The applicant's device (token hash from the device cookie; see `device.ts`) ---------- */

    /** Status of the request this device submitted. */
    deviceStatus(tokenHash: string): Promise<DeviceRegistrationStatus> {
      return repository.deviceStatus(tokenHash, clock());
    },

    /** Single use: the approved account id the first time, null afterwards or once expired. */
    consumeApproval(tokenHash: string): Promise<string | null> {
      return repository.consumeApproval(tokenHash, clock());
    },

    acknowledgeRejection(tokenHash: string): Promise<void> {
      return repository.deleteRejection(tokenHash);
    },
  };
}

export type RegistrationService = ReturnType<typeof createRegistrationService>;
