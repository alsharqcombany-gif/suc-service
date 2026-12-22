/**
 * Removes secrets and sensitive personal data before anything reaches the
 * audit store. Applied to metadata, change values, and free-text details.
 */

export const REDACTED = "[REDACTED]";

/** Normalized (lower-case, alphanumeric) fragments that mark a key sensitive. */
const SENSITIVE_KEY_FRAGMENTS = [
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "authorization",
  "cookie",
  "session",
  "csrf",
  "otp",
  "mfacode",
  "pincode",
  "cvv",
  "cardnumber",
  "iban",
  "accountnumber",
  "nationalid",
  "iqama",
  "idnumber",
  "passport",
  "ssn",
  "credential",
  "signature",
];

const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const LIMITS = {
  depth: 5,
  keysPerObject: 50,
  arrayLength: 50,
  stringLength: 500,
  serializedBytes: 8 * 1024,
};

const VALUE_PATTERNS: Array<[RegExp, string]> = [
  // JSON Web Tokens
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[REDACTED_TOKEN]"],
  // Bearer / Basic credentials
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]"],
  // key=value secrets embedded in strings or URLs
  [/\b(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?token|session(?:id)?)=([^&\s]+)/gi, "$1=[REDACTED]"],
  // Email addresses (personal data)
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
];

/** Phone, national ID, and card-like numbers: 9+ digits, optionally spaced. */
const LONG_NUMBER = /(?<![\w.-])\+?\d[\d\s-]{7,}\d(?![\w.-])/g;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function maskLongNumber(match: string): string {
  if (UUID_SHAPE.test(match)) return match;
  return match.replace(/\D/g, "").length >= 9 ? "[REDACTED_NUMBER]" : match;
}

export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEY_FRAGMENTS.some((fragment) => normalized.includes(fragment));
}

/** Strips control characters, masks secret-looking content, and truncates. */
export function redactString(value: string, maxLength = LIMITS.stringLength): string {
  let result = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  for (const [pattern, replacement] of VALUE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  result = result.replace(LONG_NUMBER, maskLongNumber);
  if (result.length > maxLength) {
    result = `${result.slice(0, maxLength)}…`;
  }
  return result;
}

/** Recursively sanitizes a value into plain JSON with sensitive data removed. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return redactString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== "object") return null; // functions, symbols
  if (depth >= LIMITS.depth) return "[TRUNCATED]";

  if (Array.isArray(value)) {
    const items = value.slice(0, LIMITS.arrayLength).map((item) => redactValue(item, depth + 1));
    if (value.length > LIMITS.arrayLength) items.push("[TRUNCATED]");
    return items;
  }

  const output: Record<string, unknown> = {};
  let count = 0;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (BLOCKED_KEYS.has(key)) continue;
    if (count >= LIMITS.keysPerObject) {
      output["_truncated"] = true;
      break;
    }
    const safeKey = redactString(key, 100);
    output[safeKey] = isSensitiveKey(key) ? REDACTED : redactValue(child, depth + 1);
    count += 1;
  }
  return output;
}

/** Sanitizes a metadata object and enforces a total size budget. */
export function redactMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!metadata) return null;
  const sanitized = redactValue(metadata);
  if (!sanitized || typeof sanitized !== "object" || Array.isArray(sanitized)) return null;
  const record = sanitized as Record<string, unknown>;
  if (Object.keys(record).length === 0) return null;
  if (Buffer.byteLength(JSON.stringify(record), "utf8") > LIMITS.serializedBytes) {
    return { _truncated: true, _reason: "metadata exceeded size limit", keys: Object.keys(record).slice(0, 20) };
  }
  return record;
}
