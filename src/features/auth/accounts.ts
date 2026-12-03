import { PROVISIONED_ONLY_ROLES, ROLE_KEYS, type SystemRoleKey } from "../../lib/roles";
import { validateEmail, validateNewPassword, type AuthErrorCode } from "./errors";
import { resolveRoleFromAppMetadata } from "./permissions";

/**
 * Account lifecycle stored in Supabase `app_metadata` (writable only with the
 * secret key, never by the user):
 *   - pending: `{ status: "pending", requested_role }`, created by an account request; no access.
 *   - active:  `{ role }`, assigned by Admin; access is defined by the role's permissions.
 * The requested role is informational. Only Admin approval grants a role.
 */

/** Exactly one Admin account exists; it is provisioned by `npm run create-admin`, never requested. */
export const MAX_ADMIN_ACCOUNTS = 1;

/** Exactly one Developer account exists; it is provisioned by `npm run create-developer`, never requested or approved. */
export const MAX_DEVELOPER_ACCOUNTS = 1;

type ProvisionedOnlyRole = (typeof PROVISIONED_ONLY_ROLES)[number];

/** Roles a person may request and Admin may approve. Admin and Developer are never among them. */
export const REQUESTABLE_ROLES = ROLE_KEYS.filter(
  (role) => !PROVISIONED_ONLY_ROLES.some((reserved) => reserved === role),
) as readonly Exclude<SystemRoleKey, ProvisionedOnlyRole>[];
export type RequestableRole = (typeof REQUESTABLE_ROLES)[number];

export type AccountStatus = "active" | "pending" | "none";

export function resolveAccountStatus(appMetadata: unknown): AccountStatus {
  if (resolveRoleFromAppMetadata(appMetadata)) return "active";
  if (appMetadata && typeof appMetadata === "object" && (appMetadata as Record<string, unknown>).status === "pending") return "pending";
  return "none";
}

export function isRequestableRole(value: unknown): value is RequestableRole {
  return typeof value === "string" && REQUESTABLE_ROLES.some((role) => role === value);
}

export type AccountRequest = Readonly<{ fullName: string; email: string; requestedRole: RequestableRole; password: string }>;

export function validateAccountRequest(input: {
  fullName: string;
  email: string;
  requestedRole: string;
  password: string;
  confirmPassword: string;
}): { ok: true; request: AccountRequest } | { ok: false; error: AuthErrorCode } {
  const fullName = input.fullName.trim().replace(/\s+/g, " ");
  const email = input.email.trim().toLowerCase();
  if (!fullName || !email || !input.requestedRole || !input.password || !input.confirmPassword) return { ok: false, error: "missingFields" };
  if (fullName.length < 2 || fullName.length > 100 || /[\u0000-\u001f<>]/.test(fullName)) return { ok: false, error: "invalidName" };
  const emailError = validateEmail(email);
  if (emailError) return { ok: false, error: emailError };
  if (!isRequestableRole(input.requestedRole)) return { ok: false, error: "invalidRole" };
  const passwordError = validateNewPassword(input.password, input.confirmPassword);
  if (passwordError) return { ok: false, error: passwordError };
  return { ok: true, request: { fullName, email, requestedRole: input.requestedRole, password: input.password } };
}

/* ---------- Admin review of pending requests ---------- */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ReviewDecision =
  | { action: "approve"; userId: string; role: RequestableRole }
  | { action: "reject"; userId: string };

export type ReviewError = "invalidRequest" | "invalidRole" | "notPending" | "forbidden" | "failed";

/** Validates reviewer input. Approval may never assign Admin or Developer. */
export function parseReviewDecision(input: { userId: string; action: string; role: string }): ReviewDecision | { error: ReviewError } {
  if (!UUID_PATTERN.test(input.userId)) return { error: "invalidRequest" };
  if (input.action === "reject") return { action: "reject", userId: input.userId };
  if (input.action !== "approve") return { error: "invalidRequest" };
  if (!isRequestableRole(input.role)) return { error: "invalidRole" };
  return { action: "approve", userId: input.userId, role: input.role };
}

/** The `app_metadata` written on approval: grants the role and closes the request. */
export function approvedAppMetadata(role: RequestableRole, reviewerId: string, now: Date) {
  return { role, status: "approved", reviewed_by: reviewerId, reviewed_at: now.toISOString() };
}

/** Safe, minimal view of a pending request for the Admin screen. */
export type PendingAccount = Readonly<{
  id: string;
  fullName: string;
  email: string;
  requestedRole: RequestableRole | null;
  requestedAt: string | null;
}>;

export function toPendingAccount(user: {
  id: string;
  email?: string;
  created_at?: string;
  app_metadata?: unknown;
  user_metadata?: unknown;
}): PendingAccount | null {
  if (resolveAccountStatus(user.app_metadata) !== "pending") return null;
  const app = (user.app_metadata ?? {}) as Record<string, unknown>;
  const profile = (user.user_metadata ?? {}) as Record<string, unknown>;
  return {
    id: user.id,
    fullName: typeof profile.full_name === "string" ? profile.full_name : "",
    email: user.email ?? "",
    requestedRole: isRequestableRole(app.requested_role) ? app.requested_role : null,
    requestedAt: typeof app.requested_at === "string" ? app.requested_at : (user.created_at ?? null),
  };
}
