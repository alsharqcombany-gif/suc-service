import { DASHBOARD_KEYS, ROLE_BY_KEY, isSystemRoleKey, type DashboardKey, type SystemRole, type SystemRoleKey } from "../../lib/roles";

/**
 * Central role → permission map for the approved system roles.
 *
 * Only permissions for capabilities that exist in the application are listed.
 * Add a permission here when its feature is implemented and its boundary is
 * confirmed in docs/ROLES_AND_PERMISSIONS.md; never check role names directly
 * in pages, actions, or components.
 *
 * This map is evaluated on the server. Client code may receive a user's
 * permission list for display only; it is never an authorization decision.
 * Future Supabase RLS policies should read the same role value from
 * `auth.jwt() -> 'app_metadata' ->> 'role'`.
 */
export const PERMISSIONS = [
  "dashboard:admin",
  "dashboard:followup",
  "dashboard:supervisor",
  "dashboard:worker",
  "dashboard:driver",
  /** Review pending account requests: approve (assign a non-Admin role) or reject. */
  "accounts:review",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Each business role currently sees only its own dashboard. Cross-role access
 * (for example Admin viewing other dashboards) is not confirmed, so it is not granted.
 *
 * Developer is the protected system-level role (system developer and technical
 * support): it holds every permission, including any added later. It is
 * honored only for the designated account (see `resolveEffectiveRole`).
 */
export const ROLE_PERMISSIONS: Readonly<Record<SystemRoleKey, readonly Permission[]>> = {
  admin: ["dashboard:admin", "accounts:review"],
  followup: ["dashboard:followup"],
  supervisor: ["dashboard:supervisor"],
  worker: ["dashboard:worker"],
  driver: ["dashboard:driver"],
  developer: PERMISSIONS,
};

export function isPermission(value: string): value is Permission {
  return PERMISSIONS.some((permission) => permission === value);
}

export function permissionsForRole(role: SystemRoleKey | null): readonly Permission[] {
  return role ? ROLE_PERMISSIONS[role] : [];
}

export function hasPermission(role: SystemRoleKey | null, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function dashboardPermission(dashboard: DashboardKey): Permission {
  return `dashboard:${dashboard}`;
}

/** Dashboards (by role key) that a role is allowed to open. */
export function accessibleDashboards(role: SystemRoleKey | null): DashboardKey[] {
  return DASHBOARD_KEYS.filter((dashboard) => hasPermission(role, dashboardPermission(dashboard)));
}

/**
 * Reads the system role from Supabase `app_metadata`, which only the service
 * role (Admin tooling or SQL) can change. `user_metadata` is user-editable and
 * must never be used for authorization. Accepts the role key (`"admin"`) or its
 * display name (`"Admin"`); anything else yields no role and no access.
 */
export function resolveRoleFromAppMetadata(appMetadata: unknown): SystemRoleKey | null {
  if (!appMetadata || typeof appMetadata !== "object") return null;
  const value = (appMetadata as Record<string, unknown>).role;
  if (typeof value !== "string") return null;
  if (isSystemRoleKey(value)) return value;
  const byName = (Object.entries(ROLE_BY_KEY) as [SystemRoleKey, SystemRole][]).find(([, name]) => name === value);
  return byName ? byName[0] : null;
}

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email || null;
}

/**
 * The role a user actually holds. Same as `resolveRoleFromAppMetadata`, except
 * that the protected Developer role is honored only for the single designated
 * account: its email must equal the server-only `DEVELOPER_EMAIL`. Any other
 * account carrying `role: "developer"` (or a missing `DEVELOPER_EMAIL`) gets no
 * role and no access, so the role cannot be granted by editing metadata alone.
 */
export function resolveEffectiveRole(
  user: { email?: string | null; app_metadata?: unknown },
  designatedDeveloperEmail: string | null | undefined,
): SystemRoleKey | null {
  const role = resolveRoleFromAppMetadata(user.app_metadata);
  if (role !== "developer") return role;
  const designated = normalizeEmail(designatedDeveloperEmail);
  return designated !== null && normalizeEmail(user.email) === designated ? role : null;
}
