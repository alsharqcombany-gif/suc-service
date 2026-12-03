import type { AuditRecord } from "./types";

const COLUMNS: Array<[string, (r: AuditRecord) => unknown]> = [
  ["id", (r) => r.id],
  ["occurred_at_utc", (r) => r.occurredAt],
  ["category", (r) => r.category],
  ["action", (r) => r.action],
  ["severity", (r) => r.severity],
  ["outcome", (r) => r.outcome],
  ["failure_reason", (r) => r.failureReason],
  ["actor_type", (r) => r.actorType],
  ["actor_user_id", (r) => r.actorUserId],
  ["actor_role", (r) => r.actorRole],
  ["actor_component", (r) => r.actorComponent],
  ["entity_type", (r) => r.entityType],
  ["entity_id", (r) => r.entityId],
  ["ip_address", (r) => r.ipAddress],
  ["browser", (r) => r.device?.browser],
  ["os", (r) => r.device?.os],
  ["device_type", (r) => r.device?.deviceType],
  ["request_id", (r) => r.requestId],
  ["changes", (r) => (r.changes ? JSON.stringify(r.changes) : null)],
  ["metadata", (r) => (r.metadata ? JSON.stringify(r.metadata) : null)],
  ["integrity_hash", (r) => r.integrityHash],
];

/** Quotes a CSV cell and neutralizes spreadsheet formula injection. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n']/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditRecordsToCsv(records: AuditRecord[]): string {
  const lines = [COLUMNS.map(([name]) => name).join(",")];
  for (const record of records) {
    lines.push(COLUMNS.map(([, get]) => csvCell(get(record))).join(","));
  }
  // BOM so spreadsheet apps read Arabic/Urdu/Hindi text as UTF-8.
  return `﻿${lines.join("\r\n")}\r\n`;
}
