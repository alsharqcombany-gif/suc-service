import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AuditRecord } from "./types";

/** Deterministic JSON: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(",")}}`;
}

type Unsealed = Omit<AuditRecord, "integrityHash" | "integrityAlgorithm">;

function digest(payload: string, key: string | undefined): string {
  return key
    ? createHmac("sha256", key).update(payload).digest("hex")
    : createHash("sha256").update(payload).digest("hex");
}

/**
 * Seals a record with a content hash. With a key (kept outside the database),
 * the HMAC makes edits detectable even by someone with database write access.
 */
export function sealRecord(record: Unsealed, key?: string): AuditRecord {
  const integrityAlgorithm = key ? "hmac-sha256" : "sha256";
  const integrityHash = digest(canonicalJson({ ...record, integrityAlgorithm }), key);
  return { ...record, integrityAlgorithm, integrityHash };
}

export function verifyRecordIntegrity(record: AuditRecord, key?: string): boolean {
  if (record.integrityAlgorithm === "hmac-sha256" && !key) return false;
  const { integrityHash, ...rest } = record;
  const expected = digest(canonicalJson(rest), record.integrityAlgorithm === "hmac-sha256" ? key : undefined);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(integrityHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
