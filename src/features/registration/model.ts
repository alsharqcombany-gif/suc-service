import { createHash } from "node:crypto";
import { isLocale, type Locale } from "../../i18n/config";
import { isAssignableRole, isRequestableRole, type AssignableRole, type RequestableRole } from "../auth/accounts";
import { validateEmail, validateNewPassword, type AuthErrorCode } from "../auth/errors";

/**
 * Approval-based registration (pure rules, no I/O). Admin approval is the only
 * gate: there is no email, SMS, or OTP verification.
 *
 * Lifecycle:
 *   1. A visitor submits full name, one contact (an email address or a mobile
 *      number; contact details only, never verified), a password and a
 *      requested role. The server stores a `pending` row in
 *      `registration_requests` with a bcrypt hash of the password (never the
 *      password); the database assigns the username (employee ID, e.g.
 *      emp1001). No Auth user exists.
 *   2. Admin approves → the Auth user is created from that hash, with the
 *      username and the Admin-chosen role, and the row is deleted. The person
 *      can sign in at once with their username, email, or phone.
 *      Admin rejects → the row (all personal data and the hash) is deleted.
 */

/** A claim older than this is considered abandoned (server crash mid-approval) and may be retaken. */
export const APPROVAL_CLAIM_TTL_MS = 10 * 60 * 1000;

export const RATE_LIMITS = {
  /** Submissions per client IP. */
  ip: { limit: 5, windowSeconds: 60 * 60 },
  /** Submissions per email address. */
  email: { limit: 3, windowSeconds: 60 * 60 },
  /** Submissions per phone number. */
  phone: { limit: 3, windowSeconds: 60 * 60 },
} as const;

export type RegistrationInput = Readonly<{
  fullName: string;
  email: string | null;
  phone: string | null;
  password: string;
  requestedRole: RequestableRole;
  locale: Locale;
}>;

export type RegistrationFieldError = Extract<
  AuthErrorCode,
  "missingFields" | "invalidName" | "invalidEmail" | "invalidPhone" | "invalidRole" | "contactRequired" | "passwordTooShort" | "passwordTooLong" | "passwordMismatch" | "weakPassword"
>;

const CONTROL_OR_MARKUP = /[\u0000-\u001f\u007f<>]/;

const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * Normalizes a mobile number to E.164. Saudi local forms are accepted:
 * `05XXXXXXXX` and `5XXXXXXXX` become `+9665XXXXXXXX`; `00…` becomes `+…`.
 * Egyptian mobiles (Egypt is the temporary test region, see
 * `features/tracking/config.ts`) are accepted the same way: `01[0125]XXXXXXXX`
 * and `201[0125]XXXXXXXX` become `+201[0125]XXXXXXXX`, so a number registered
 * as `+20…` also signs in when typed in its local form.
 * Returns null when the result is not a valid E.164 number.
 */
export function normalizePhone(value: string): string | null {
  if (value.length > 32) return null;
  let phone = value.trim().replace(/[\s\-().]/g, "");
  if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
  else if (/^05[0-9]{8}$/.test(phone)) phone = `+966${phone.slice(1)}`;
  else if (/^5[0-9]{8}$/.test(phone)) phone = `+966${phone}`;
  else if (/^9665[0-9]{8}$/.test(phone)) phone = `+${phone}`;
  else if (/^01[0125][0-9]{8}$/.test(phone)) phone = `+20${phone.slice(1)}`;
  else if (/^201[0125][0-9]{8}$/.test(phone)) phone = `+${phone}`;
  return E164.test(phone) ? phone : null;
}

/**
 * Usernames (system-assigned employee IDs such as `emp1001`): 3–32 lowercase
 * letters, digits, ".", "_" or "-", starting with a letter or digit.
 */
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;

export function normalizeUsername(value: string): string | null {
  const username = value.trim().toLowerCase();
  return USERNAME_PATTERN.test(username) ? username : null;
}

/** bcrypt uses only the first 72 bytes of a password; longer ones are refused rather than silently cut. */
export const MAX_PASSWORD_BYTES = 72;

/**
 * Server-side validation of the public form. `contact` is one field holding an
 * email address (it contains "@") or a mobile number; it is required. The
 * username is not submitted: the database assigns it. The role is informational only.
 */
export function validateRegistrationInput(input: {
  fullName: string;
  contact: string;
  password: string;
  confirmPassword: string;
  requestedRole: string;
  locale: string;
}): { ok: true; value: RegistrationInput } | { ok: false; error: RegistrationFieldError } {
  const fullName = input.fullName.trim().replace(/\s+/g, " ");
  const contact = input.contact.trim();
  if (!fullName || !input.requestedRole || !input.password || !input.confirmPassword) return { ok: false, error: "missingFields" };
  if (!contact) return { ok: false, error: "contactRequired" };
  if (fullName.length < 2 || fullName.length > 100 || CONTROL_OR_MARKUP.test(fullName)) return { ok: false, error: "invalidName" };
  let email: string | null = null;
  let phone: string | null = null;
  if (contact.includes("@")) {
    email = contact.toLowerCase();
    if (validateEmail(email)) return { ok: false, error: "invalidEmail" };
  } else {
    phone = normalizePhone(contact);
    if (!phone) return { ok: false, error: "invalidPhone" };
  }
  // Only "missingFields", "passwordTooShort" or "passwordMismatch" are possible here.
  const passwordError = validateNewPassword(input.password, input.confirmPassword);
  if (passwordError) return { ok: false, error: passwordError as RegistrationFieldError };
  if (Buffer.byteLength(input.password, "utf8") > MAX_PASSWORD_BYTES) return { ok: false, error: "passwordTooLong" };
  if (!isRequestableRole(input.requestedRole)) return { ok: false, error: "invalidRole" };
  return {
    ok: true,
    value: { fullName, email, phone, password: input.password, requestedRole: input.requestedRole, locale: isLocale(input.locale) ? input.locale : "ar" },
  };
}

/**
 * Sign-in identifier: a username, an email, or a mobile number. `phone` is the
 * E.164 form when the text is a valid mobile number, so the lookup can match a
 * contact phone typed in any local format.
 */
export function parseLoginIdentifier(value: string): { identifier: string; phone: string | null } | null {
  const identifier = value.trim().toLowerCase();
  if (!identifier || identifier.length > 254) return null;
  return { identifier, phone: identifier.includes("@") ? null : normalizePhone(identifier) };
}

/**
 * Auth needs an email for password sign-in. Accounts registered without one get
 * this internal address: never shown, never emailed (`.invalid` cannot resolve).
 */
export const INTERNAL_EMAIL_DOMAIN = "accounts.suc-services.invalid";

export function authEmailFor(username: string, email: string | null): string {
  return email ?? `${username}@${INTERNAL_EMAIL_DOMAIN}`;
}

export function isInternalEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.toLowerCase().endsWith(`@${INTERNAL_EMAIL_DOMAIN}`);
}

/** Rate-limit bucket key: a hash, so raw IPs, emails and phones are never stored. */
export function rateLimitBucket(kind: keyof typeof RATE_LIMITS, value: string): string {
  return createHash("sha256").update(`registration:${kind}:${value.trim().toLowerCase()}`, "utf8").digest("hex");
}

/* ---------- Admin review ---------- */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export type RegistrationReviewError = "invalidRequest" | "invalidRole" | "notPending" | "forbidden" | "accountExists" | "failed";

export type RegistrationDecision =
  | { action: "approve"; requestId: string; role: AssignableRole }
  | { action: "reject"; requestId: string };

/** The Admin-chosen role is validated here; Admin and Developer can never be assigned. Car Wash can only be assigned here (2026-12-19). */
export function parseRegistrationDecision(input: { requestId: string; action: string; role: string }): RegistrationDecision | { error: RegistrationReviewError } {
  if (!isUuid(input.requestId)) return { error: "invalidRequest" };
  if (input.action === "reject") return { action: "reject", requestId: input.requestId.toLowerCase() };
  if (input.action !== "approve") return { error: "invalidRequest" };
  if (!isAssignableRole(input.role)) return { error: "invalidRole" };
  return { action: "approve", requestId: input.requestId.toLowerCase(), role: input.role };
}

/* ---------- Account metadata (Supabase app_metadata, server-writable only) ---------- */

/** Written when the approved account is created. `username` and `contact_phone` are used by the sign-in lookup. */
export function approvedAppMetadata(input: { role: AssignableRole; username: string; phone: string | null; reviewerId: string; now: Date }) {
  return {
    role: input.role,
    status: "active",
    username: input.username,
    ...(input.phone ? { contact_phone: input.phone } : {}),
    approved_by: input.reviewerId,
    approved_at: input.now.toISOString(),
  };
}
