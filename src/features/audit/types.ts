import type { SystemRole } from "../../lib/roles";
import type {
  AuditAction,
  AuditCategory,
  AuditEntityType,
  AuditFailureReason,
  AuditSeverity,
} from "./catalog";

/**
 * Who performed the action. Build this from the server-side session only —
 * never from client-supplied identity or role values.
 */
export type AuditActor =
  | { type: "user"; userId: string; role: SystemRole }
  | {
      /** Unauthenticated caller, e.g. a failed login. */
      type: "anonymous";
      /**
       * Login identifier the caller attempted (e.g. username). It is never
       * stored in clear text: it is replaced by a keyed fingerprint, or dropped
       * when no fingerprint key is configured.
       */
      attemptedIdentifier?: string;
    }
  | { type: "system"; component: string };

export interface AuditRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export type AuditOutcome = "success" | "failure";

export interface AuditEventInput {
  action: AuditAction;
  actor: AuditActor;
  outcome: AuditOutcome;
  failureReason?: AuditFailureReason;
  /** Short operator-facing note. Redacted and truncated before storage. */
  failureDetail?: string;
  entity?: { type: AuditEntityType; id: string };
  /** Before/after snapshots; only changed fields are stored, redacted. */
  changes?: { before?: Record<string, unknown> | null; after?: Record<string, unknown> | null };
  metadata?: Record<string, unknown>;
  request?: AuditRequestContext;
  /** Stable key for the logical event; repeats are stored once. */
  idempotencyKey?: string;
}

export interface AuditFieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface AuditDeviceInfo {
  browser: string | null;
  os: string | null;
  deviceType: "desktop" | "mobile" | "tablet" | "bot" | "unknown";
}

/** The immutable stored record. */
export interface AuditRecord {
  id: string;
  /** Server clock, ISO-8601 UTC. */
  occurredAt: string;
  category: AuditCategory;
  action: AuditAction;
  severity: AuditSeverity;
  actorType: AuditActor["type"];
  actorUserId: string | null;
  actorRole: SystemRole | null;
  actorComponent: string | null;
  identifierFingerprint: string | null;
  entityType: AuditEntityType | null;
  entityId: string | null;
  outcome: AuditOutcome;
  failureReason: AuditFailureReason | null;
  failureDetail: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  device: AuditDeviceInfo | null;
  requestId: string | null;
  changes: AuditFieldChange[] | null;
  metadata: Record<string, unknown> | null;
  idempotencyKey: string | null;
  integrityAlgorithm: "sha256" | "hmac-sha256";
  integrityHash: string;
}

export type AuditWriteResult =
  | { status: "recorded"; record: AuditRecord }
  | { status: "duplicate"; record: AuditRecord }
  | { status: "failed"; error: Error };
