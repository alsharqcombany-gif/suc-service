import "server-only";
import { createAuditLogger, type AuditLogger, type AuditLoggerOptions } from "./logger";
import { createAuditReader, type AuditReader } from "./reader";
import { InMemoryAuditStore, type AuditStore } from "./store";

/**
 * Server entry point for audit logging. Import from here in route handlers,
 * server actions, and domain services — never from client components.
 *
 * No database is approved yet, so there is no production store. Call
 * configureAuditLogging() with a database-backed AuditStore once one exists.
 * Until then, production use throws instead of silently writing to memory.
 */

let instance: { store: AuditStore; logger: AuditLogger; reader: AuditReader } | null = null;

export function configureAuditLogging(options: Omit<AuditLoggerOptions, "integrityKey" | "fingerprintKey"> & Partial<Pick<AuditLoggerOptions, "integrityKey" | "fingerprintKey">>) {
  const logger = createAuditLogger({
    integrityKey: process.env.AUDIT_INTEGRITY_KEY || undefined,
    fingerprintKey: process.env.AUDIT_FINGERPRINT_KEY || undefined,
    ...options,
  });
  instance = { store: options.store, logger, reader: createAuditReader({ store: options.store, logger }) };
  return instance;
}

function getInstance() {
  if (instance) return instance;
  if (process.env.NODE_ENV === "production") {
    throw new Error("Audit logging is not configured: call configureAuditLogging() with a durable AuditStore.");
  }
  console.warn("[audit] Using the non-durable in-memory audit store (development only).");
  return configureAuditLogging({ store: new InMemoryAuditStore() });
}

export function getAuditLogger(): AuditLogger {
  return getInstance().logger;
}

export function getAuditReader(): AuditReader {
  return getInstance().reader;
}

export { getAuditRequestContext } from "./request-context";
export { AuditWriteError } from "./logger";
export { AuditAccessDeniedError, canReadAuditLogs } from "./reader";
export { AuditValidationError } from "./validation";
export { verifyRecordIntegrity } from "./integrity";
export { AUDIT_ACTIONS, type AuditAction } from "./catalog";
export type { AuditActor, AuditEventInput, AuditRecord } from "./types";
export type { AuditStore } from "./store";
