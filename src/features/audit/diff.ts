import { REDACTED, isSensitiveKey, redactValue } from "./redaction";
import type { AuditFieldChange } from "./types";

const MAX_CHANGES = 100;
const MAX_FLATTEN_DEPTH = 3;

type Flat = Map<string, unknown>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function flatten(value: Record<string, unknown> | null | undefined, prefix = "", depth = 0, out: Flat = new Map()): Flat {
  if (!value) return out;
  for (const [key, child] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(child) && depth < MAX_FLATTEN_DEPTH && !isSensitiveKey(key)) {
      flatten(child, path, depth + 1, out);
    } else {
      out.set(path, child);
    }
  }
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function pathIsSensitive(path: string): boolean {
  return path.split(".").some(isSensitiveKey);
}

/**
 * Returns only the fields whose value changed. Sensitive fields are reported
 * as changed but their values are replaced with "[REDACTED]".
 */
export function computeChanges(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): AuditFieldChange[] | null {
  if (!before && !after) return null;
  const left = flatten(before);
  const right = flatten(after);
  const fields = Array.from(new Set([...left.keys(), ...right.keys()])).sort();

  const changes: AuditFieldChange[] = [];
  for (const field of fields) {
    const a = left.has(field) ? left.get(field) : null;
    const b = right.has(field) ? right.get(field) : null;
    if (sameValue(a, b)) continue;
    if (changes.length >= MAX_CHANGES) {
      changes.push({ field: "_truncated", before: null, after: `${fields.length} fields compared` });
      break;
    }
    const sensitive = pathIsSensitive(field);
    changes.push({
      field,
      before: sensitive ? (a === null ? null : REDACTED) : redactValue(a),
      after: sensitive ? (b === null ? null : REDACTED) : redactValue(b),
    });
  }
  return changes.length > 0 ? changes : null;
}
