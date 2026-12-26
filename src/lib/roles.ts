export const SYSTEM_ROLES = [
  "Admin",
  "Follow-up Department",
  "Maintenance Supervisor",
  "Worker",
  "Driver",
  "Car Wash",
  "Applications Department",
  "Developer",
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

/** Roles that have their own dashboard (`/{locale}/roles/{key}`). */
export const DASHBOARD_KEYS = ["admin", "followup", "supervisor", "worker", "driver", "carwash", "applications"] as const;

export type DashboardKey = (typeof DASHBOARD_KEYS)[number];

/**
 * Field-staff roles that share one dashboard: the same layout, sidebar, and
 * pages, with role-specific content chosen in `features/field/dashboard.ts`.
 * Car Wash (المغسلة, user decision 2026-12-19): an account of a Sakaka branch that
 * records wash tasks for the Workers of the Sakaka branches.
 */
export const FIELD_ROLE_KEYS = ["worker", "driver", "carwash"] as const satisfies readonly DashboardKey[];

export type FieldRoleKey = (typeof FIELD_ROLE_KEYS)[number];

/**
 * Applications Department (قسم التطبيقات, key `applications`, user request 2026-12-22): the office
 * department that owns the Drivers and their trips, across every branch. The Follow-up Department
 * keeps the other field roles (Maintenance Supervisor, Worker) and never sees Driver operations.
 */
export const APPLICATIONS_ROLE_KEY = "applications" as const satisfies DashboardKey;

/**
 * Travelers: the roles whose trips are tracked, each owned by one monitoring department
 * (user decision 2026-12-22). Drivers belong to the Applications Department; the other
 * travelers (Maintenance Supervisor, Worker) to the Follow-up Department. Car Wash has no trips.
 */
export const DRIVER_TRAVELER_ROLES = ["driver"] as const satisfies readonly DashboardKey[];
export const STAFF_TRAVELER_ROLES = ["supervisor", "worker"] as const satisfies readonly DashboardKey[];
export type TravelerRole = (typeof DRIVER_TRAVELER_ROLES)[number] | (typeof STAFF_TRAVELER_ROLES)[number];

export function isFieldRole(value: string | null | undefined): value is FieldRoleKey {
  return FIELD_ROLE_KEYS.some((role) => role === value);
}

/**
 * `developer` is the protected system-level role for the system developer and
 * technical support. It has a dedicated system console and can open the field and
 * Applications dashboards (none that is about vehicles, user decision 2026-12-26). Exactly one account may hold it (see `npm run create-developer`).
 */
export const ROLE_KEYS = [...DASHBOARD_KEYS, "developer"] as const;

export type SystemRoleKey = (typeof ROLE_KEYS)[number];

/**
 * Roles that are provisioned only by a server-side script, never requested,
 * approved, or assigned through the application.
 */
export const PROVISIONED_ONLY_ROLES = ["admin", "developer"] as const satisfies readonly SystemRoleKey[];

/**
 * Roles nobody can request at sign-up; only the Admin assigns them when approving a request
 * (Car Wash, user decision 2026-12-19).
 */
export const ADMIN_ASSIGNED_ROLES = ["carwash"] as const satisfies readonly SystemRoleKey[];

/** Branches the Car Wash role belongs to and serves: every branch whose name names Sakaka (سكاكا). */
export function isSakakaBranchName(name: string | null | undefined): boolean {
  if (!name) return false;
  return name.includes("سكاكا") || /sakaka/i.test(name);
}

/**
 * A Car Wash account belongs to every Sakaka branch at once (user decision 2026-12-19, later): it
 * never picks one, and its profile shows this label. One Sakaka branch is still stored as its
 * server-held `branch_id`, only to anchor branch-scoped checks (`workBranchIds`, communications).
 */
export const SAKAKA_ALL_BRANCHES_LABEL = "جميع فروع سكاكا";

export const ROLE_BY_KEY: Record<SystemRoleKey, SystemRole> = {
  admin: "Admin",
  followup: "Follow-up Department",
  supervisor: "Maintenance Supervisor",
  worker: "Worker",
  driver: "Driver",
  carwash: "Car Wash",
  applications: "Applications Department",
  developer: "Developer",
};

export function isSystemRoleKey(value: string): value is SystemRoleKey {
  return ROLE_KEYS.some((role) => role === value);
}

export function isDashboardKey(value: string): value is DashboardKey {
  return DASHBOARD_KEYS.some((dashboard) => dashboard === value);
}

/**
 * Account profile rules per role (user decision 2026-12-22):
 * - Branch: `none` = the role works across every branch and is never asked for one (Follow-up,
 *   Applications, Developer); `allSakaka` = Car Wash, which belongs to every Sakaka branch and picks
 *   none; `optional` = Admin, free to choose a branch or not; `required` = branch-scoped field staff.
 * - ID number (رقم الإقامة / الهوية): required of every role except the office departments and the
 *   Developer, who are never asked for it.
 * Address and city are optional for everyone.
 */
export type ProfileBranchRule = "required" | "optional" | "none" | "allSakaka";

export function profileBranchRule(role: SystemRoleKey): ProfileBranchRule {
  if (role === "followup" || role === "applications" || role === "developer") return "none";
  if (role === "carwash") return "allSakaka";
  if (role === "admin") return "optional";
  return "required";
}

export function profileRequiresIdNumber(role: SystemRoleKey): boolean {
  return !(role === "followup" || role === "applications" || role === "developer");
}
