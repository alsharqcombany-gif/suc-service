import { createHmac, randomUUID } from "node:crypto";
import { getActionDefinition } from "./catalog";
import { computeChanges } from "./diff";
import { sealRecord } from "./integrity";
import { redactMetadata, redactString } from "./redaction";
import { normalizeIp, parseUserAgent, sanitizeRequestId, sanitizeUserAgent } from "./request-context";
import type { AuditStore } from "./store";
import type { AuditEventInput, AuditRecord, AuditWriteResult } from "./types";
import { AuditValidationError, validateAuditEvent } from "./validation";

export class AuditWriteError extends Error {
  readonly action: string;
  constructor(action: string, cause: unknown) {
    super(`Audit record for ${action} could not be written`, { cause });
    this.name = "AuditWriteError";
    this.action = action;
  }
}

export interface AuditFailureReport {
  action: string;
  errorName: string;
  message: string;
  /** Database error code (e.g. Postgres SQLSTATE or PostgREST code), when known. */
  code?: string;
  issues?: string[];
  failClosed: boolean;
  at: string;
}

export interface AuditLoggerOptions<Tx = unknown> {
  store: AuditStore<Tx>;
  /** HMAC key for record integrity hashes. Keep outside the database. */
  integrityKey?: string;
  /** HMAC key for fingerprinting attempted login identifiers. Without it they are dropped. */
  fingerprintKey?: string;
  /** Where write failures are reported. Defaults to a structured console.error. */
  onFailure?: (report: AuditFailureReport) => void;
  clock?: () => Date;
  generateId?: () => string;
}

export interface RecordOptions<Tx = unknown> {
  /** Write inside the caller's database transaction. */
  tx?: Tx;
  /** Override the catalog's failClosed setting for this call (can only make it stricter). */
  failClosed?: boolean;
}

export interface AuditLoggerHealth {
  failures: number;
  lastFailure: AuditFailureReport | null;
}

export interface AuditLogger<Tx = unknown> {
  /**
   * Validates, sanitizes, seals, and appends an event. Every failure is
   * reported to onFailure and counted. For fail-closed actions the error is
   * then rethrown as AuditWriteError; otherwise a `failed` result is returned.
   */
  record(input: AuditEventInput, options?: RecordOptions<Tx>): Promise<AuditWriteResult>;
  health(): AuditLoggerHealth;
}

const defaultOnFailure = (report: AuditFailureReport) => {
  // Structured, payload-free line so the failure is visible to log monitoring.
  console.error(JSON.stringify({ level: "error", event: "audit_log_write_failed", ...report }));
};

function errorCode(error: Error): string | undefined {
  const code: unknown = (error as Error & { code?: unknown }).code;
  return typeof code === "string" && code ? code.slice(0, 20) : undefined;
}

function fingerprint(identifier: string | undefined, key: string | undefined): string | null {
  if (!identifier || !key) return null;
  const normalized = identifier.trim().toLowerCase();
  return normalized ? createHmac("sha256", key).update(normalized).digest("hex") : null;
}

export function createAuditLogger<Tx = unknown>(options: AuditLoggerOptions<Tx>): AuditLogger<Tx> {
  const clock = options.clock ?? (() => new Date());
  const generateId = options.generateId ?? randomUUID;
  const onFailure = options.onFailure ?? defaultOnFailure;
  const health: AuditLoggerHealth = { failures: 0, lastFailure: null };

  function build(event: AuditEventInput): AuditRecord {
    const definition = getActionDefinition(event.action);
    const actor = event.actor;
    const userAgent = sanitizeUserAgent(event.request?.userAgent);
    return sealRecord(
      {
        id: generateId(),
        occurredAt: clock().toISOString(),
        category: definition.category,
        action: event.action,
        severity: definition.severity,
        actorType: actor.type,
        actorUserId: actor.type === "user" ? actor.userId : null,
        actorRole: actor.type === "user" ? actor.role : null,
        actorComponent: actor.type === "system" ? actor.component : null,
        identifierFingerprint: actor.type === "anonymous" ? fingerprint(actor.attemptedIdentifier, options.fingerprintKey) : null,
        entityType: event.entity?.type ?? null,
        entityId: event.entity?.id ?? null,
        outcome: event.outcome,
        failureReason: event.outcome === "failure" ? event.failureReason ?? "other" : null,
        failureDetail: event.failureDetail ? redactString(event.failureDetail, 200) : null,
        ipAddress: normalizeIp(event.request?.ipAddress),
        userAgent,
        device: parseUserAgent(userAgent),
        requestId: sanitizeRequestId(event.request?.requestId),
        changes: event.changes ? computeChanges(event.changes.before, event.changes.after) : null,
        metadata: redactMetadata(event.metadata),
        idempotencyKey: event.idempotencyKey ?? null,
      },
      options.integrityKey,
    );
  }

  return {
    async record(input, recordOptions = {}) {
      const action = typeof input?.action === "string" ? input.action.slice(0, 80) : "unknown";
      let failClosed = recordOptions.failClosed === true;
      try {
        const event = validateAuditEvent(input);
        failClosed = failClosed || getActionDefinition(event.action).failClosed;
        const result = await options.store.append(build(event), recordOptions.tx);
        return result.status === "inserted"
          ? { status: "recorded", record: result.record }
          : { status: "duplicate", record: result.record };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        // Unknown/invalid actions are programming errors: fail closed.
        if (err instanceof AuditValidationError) failClosed = true;
        const report: AuditFailureReport = {
          action,
          errorName: err.name,
          message: err.message.slice(0, 300),
          code: errorCode(err),
          issues: err instanceof AuditValidationError ? err.issues : undefined,
          failClosed,
          at: clock().toISOString(),
        };
        health.failures += 1;
        health.lastFailure = report;
        try {
          onFailure(report);
        } catch {
          defaultOnFailure(report);
        }
        if (failClosed) throw new AuditWriteError(action, err);
        return { status: "failed", error: err };
      }
    },
    health: () => ({ ...health }),
  };
}
