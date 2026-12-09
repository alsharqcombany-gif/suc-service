export const SYSTEM_ROLES = [
  "Admin",
  "Follow-up Department",
  "Maintenance Supervisor",
  "Worker",
  "Driver",
  "Developer",
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

/** Roles that have their own dashboard (`/{locale}/roles/{key}`). */
export const DASHBOARD_KEYS = ["admin", "followup", "supervisor", "worker", "driver"] as const;

export type DashboardKey = (typeof DASHBOARD_KEYS)[number];

/**
 * Field-staff roles that share one dashboard: the same layout, sidebar, and
 * pages, with role-specific content chosen in `features/field/dashboard.ts`.
 */
export const FIELD_ROLE_KEYS = ["worker", "driver"] as const satisfies readonly DashboardKey[];

export type FieldRoleKey = (typeof FIELD_ROLE_KEYS)[number];

export function isFieldRole(value: string | null | undefined): value is FieldRoleKey {
  return FIELD_ROLE_KEYS.some((role) => role === value);
}

/**
 * `developer` is the protected system-level role for the system developer and
 * technical support. It has a dedicated system console and can open every
 * business dashboard. Exactly one account may hold it (see `npm run create-developer`).
 */
export const ROLE_KEYS = [...DASHBOARD_KEYS, "developer"] as const;

export type SystemRoleKey = (typeof ROLE_KEYS)[number];

/**
 * Roles that are provisioned only by a server-side script, never requested,
 * approved, or assigned through the application.
 */
export const PROVISIONED_ONLY_ROLES = ["admin", "developer"] as const satisfies readonly SystemRoleKey[];

export const ROLE_BY_KEY: Record<SystemRoleKey, SystemRole> = {
  admin: "Admin",
  followup: "Follow-up Department",
  supervisor: "Maintenance Supervisor",
  worker: "Worker",
  driver: "Driver",
  developer: "Developer",
};

export function isSystemRoleKey(value: string): value is SystemRoleKey {
  return ROLE_KEYS.some((role) => role === value);
}

export function isDashboardKey(value: string): value is DashboardKey {
  return DASHBOARD_KEYS.some((dashboard) => dashboard === value);
}
