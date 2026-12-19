import { ADMIN_ASSIGNED_ROLES, PROVISIONED_ONLY_ROLES, ROLE_KEYS, type SystemRoleKey } from "../../lib/roles";
import { resolveRoleFromAppMetadata } from "./permissions";

/**
 * Account lifecycle stored in Supabase `app_metadata` (writable only with the
 * secret key, never by the user):
 *   - pending: `{ status: "pending", requested_role }`, created by the public
 *     registration form (src/features/registration) with the applicant's own
 *     password; no role and no access until Admin approves it.
 *   - active:  `{ role }`; access is defined by the role's permissions.
 *   - invited: `{ status: "invited" }`, legacy only (an earlier invitation flow).
 */

/** Exactly one Admin account exists; it is provisioned by `npm run create-admin`, never requested. */
export const MAX_ADMIN_ACCOUNTS = 1;

/** Exactly one Developer account exists; it is provisioned by `npm run create-developer`, never requested or approved. */
export const MAX_DEVELOPER_ACCOUNTS = 1;

type ProvisionedOnlyRole = (typeof PROVISIONED_ONLY_ROLES)[number];

type AdminAssignedRole = (typeof ADMIN_ASSIGNED_ROLES)[number];

/** Roles the Admin may give when approving a request. Admin and Developer are never among them. */
export const ASSIGNABLE_ROLES = ROLE_KEYS.filter(
  (role) => !PROVISIONED_ONLY_ROLES.some((reserved) => reserved === role),
) as readonly Exclude<SystemRoleKey, ProvisionedOnlyRole>[];
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** Roles a person may request at sign-up: the assignable ones except those only the Admin gives (Car Wash). */
export const REQUESTABLE_ROLES = ASSIGNABLE_ROLES.filter(
  (role) => !ADMIN_ASSIGNED_ROLES.some((reserved) => reserved === role),
) as readonly Exclude<AssignableRole, AdminAssignedRole>[];
export type RequestableRole = (typeof REQUESTABLE_ROLES)[number];

export type AccountStatus = "active" | "invited" | "pending" | "none";

export function resolveAccountStatus(appMetadata: unknown): AccountStatus {
  if (resolveRoleFromAppMetadata(appMetadata)) return "active";
  const status = appMetadata && typeof appMetadata === "object" ? (appMetadata as Record<string, unknown>).status : undefined;
  if (status === "invited") return "invited";
  if (status === "pending") return "pending";
  return "none";
}

export function isRequestableRole(value: unknown): value is RequestableRole {
  return typeof value === "string" && REQUESTABLE_ROLES.some((role) => role === value);
}

export function isAssignableRole(value: unknown): value is AssignableRole {
  return typeof value === "string" && ASSIGNABLE_ROLES.some((role) => role === value);
}
