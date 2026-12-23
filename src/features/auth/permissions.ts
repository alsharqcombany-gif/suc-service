import { DASHBOARD_KEYS, DRIVER_TRAVELER_ROLES, ROLE_BY_KEY, STAFF_TRAVELER_ROLES, isSystemRoleKey, type DashboardKey, type SystemRole, type SystemRoleKey, type TravelerRole } from "../../lib/roles";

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
  "dashboard:carwash",
  "dashboard:applications",
  /** Review pending account requests: approve (assign a non-Admin role) or reject. */
  "accounts:review",
  /**
   * "View as" (تبديل الحساب, 2026-12-12): open the app as a Follow-up,
   * Maintenance Supervisor, Worker, or Driver account to see what they see.
   * View only: every change is refused while viewing (`features/view-as`).
   */
  "accounts:view-as",
  /** Read the branch directory and create, edit, activate, or deactivate branches. */
  "branches:manage",
  /**
   * Communications: list the accounts in reach, read the caller's own direct
   * conversations with them, and send messages. Every role holds it since
   * 2026-12-17 (Worker and Driver joined). Reach follows branch isolation:
   * two field-staff accounts (Maintenance Supervisor, Worker, Driver) must
   * share a branch; Admin reaches everyone. The Developer chats with Admins
   * only (2026-12-19, migration 20261219230000).
   */
  "communications:manage",
  /** Send this account's own GPS points and tracking status (Maintenance Supervisor and, since 2026-12-09, Worker field tracking). */
  "tracking:report",
  /**
   * Open the Trips monitoring area: live map, detection events, trip detail with notes and live
   * camera, movement history, long-open trips and road incidents. Which travelers it shows is set
   * by `trips:monitor-drivers` / `trips:monitor-staff` (`travelerRolesFor`); without either it
   * shows nobody.
   */
  "tracking:manage",
  /** Edit branch and workshop geofences on the Trips page (Admin, Follow-up; split from `tracking:manage` on 2026-12-22, unchanged holders). */
  "tracking:geofences",
  /**
   * Monitor Driver travelers (Applications Department, user decision 2026-12-22): their trips,
   * live position, camera, history, trip-start alerts, road incidents, and closing their long trips.
   */
  "trips:monitor-drivers",
  /**
   * Monitor the other travelers, Maintenance Supervisors and Workers (Follow-up Department):
   * the same trip surfaces as `trips:monitor-drivers`, never a Driver's.
   */
  "trips:monitor-staff",
  /**
   * Driver directory and driver profiles across every branch (Applications Department,
   * 2026-12-22): status, current trip, trip history and distance. Read only.
   */
  "drivers:view",
  /** Capture and upload photos to maintenance cards the account is responsible for. */
  "maintenance-photos:upload",
  /**
   * Technical support for one's own account: create tickets (with images),
   * read them, follow their status, and reply. Every role holds it; queries
   * are always scoped to tickets the account created.
   */
  "support:use",
  /**
   * Technical support desk: read every ticket, assign it to an Admin or
   * Developer account, respond, and change its status (resolve, close, reopen).
   */
  "support:manage",
  /** Read the branch daily report (fleet, trips, and maintenance counts). */
  "reports:view",
  /**
   * See money in reports: estimated cost, paid to date, and outstanding. The
   * server omits these values entirely for callers without it.
   */
  "reports:financial",
  /**
   * Maintenance cards of the vehicles the account supervises (the vehicle's
   * supervisor or the branch's supervisor): create cards, edit them, move them
   * along the workflow, record the final inspection, and manage their tasks.
   */
  "maintenance:manage",
  /** Workshop directory: list and rate workshops, add workshops, edit those the account added or whose branch it supervises. */
  "workshops:manage",
  /**
   * My Trips: the account's own trips and the trips of vehicles it supervises;
   * start and end its own trips. Worker (since 2026-12-09): own trips only, any
   * vehicle, no maintenance-card link (decided by the absence of `maintenance:manage`).
   */
  "trips:own",
  /**
   * Read-only fleet monitoring across every branch: vehicles, maintenance
   * cards, and workshops (Follow-up Department). Money is shown only to
   * callers that also hold `reports:financial`.
   */
  "fleet:view",
  /**
   * "Request update" on a maintenance card (Follow-up Department, user
   * decision 2026-12-10): a logged request that notifies the vehicle's
   * supervisor. Escalation itself is the delay monitor's (2026-12-13).
   */
  "maintenance:request-update",
  /**
   * Decide a Maintenance Supervisor's extension request (approve or reject,
   * with a note). Follow-up decides; the Admin can too (2026-12-13).
   */
  "maintenance:extension-decide",
  /** Reverse the latest extension decision on an open card (Admin, 2026-12-13). */
  "maintenance:extension-override",
  /**
   * Delay monitoring settings (2026-12-13): the maintenance threshold bands,
   * caps, hold and overdue rules, and the road incident thresholds.
   */
  "delays:settings",
  /** Bookmark vehicles and maintenance cards and list them on the Saved page (own bookmarks only). */
  "saved:use",
  /**
   * Operational notifications feed: new messages, delays at the reader's
   * level (Follow-up: level 2 and road incidents; Admin: level 3) and
   * extension requests to decide, assigned task alerts, the reader's direct notifications, and
   * support ticket activity the reader may see.
   */
  "notifications:operational",
  /**
   * Own notifications feed (Maintenance Supervisor, Worker, Driver): new
   * messages, the reader's direct notifications, their own support ticket
   * activity, late assigned tasks, and the delays they are responsible for
   * (with the decisions on their extension requests).
   */
  "notifications:own",
  /** Record one's own completed work with a photo, and follow its review. */
  "work:submit",
  /** Review Workers' recorded work: approve or reject each report once (final). */
  "work:review",
  /**
   * Evaluation cards (Admin Settings → Performance evaluations): set, change,
   * or remove the 1–5 rating a Worker receives when Follow-up approves a task
   * of each type. Changes never alter ratings already received.
   */
  "evaluations:manage",
  /**
   * Fault categories (Admin Settings, 2026-12-13): each category's range of
   * days and default for a new card's expected completion date, whether the
   * Maintenance Supervisor picks the days, adding categories (names in the
   * four languages), hiding them, and deleting an added one no card uses.
   */
  "fault-types:manage",
  /**
   * Excellence & evaluation dashboard: the daily ranking and the monthly top 3
   * of the Workers of the caller's own branch (server-held
   * `app_metadata.branch_id`), never another branch's.
   */
  "excellence:view",
  /** The same dashboard for every branch together or any one branch (user request 2026-12-23). Admin only. */
  "excellence:view-all",
  /**
   * Task assignment (branch page, 2026-12-09): assign a task to a
   * Maintenance Supervisor, Worker, or Driver of a branch team and see every
   * task's status.
   */
  "tasks:assign",
  /** Tasks assigned to oneself (as responsible or backup): see them and move them new → in progress → completed. */
  "tasks:assigned",
  /**
   * Driver transport (Maintenance Supervisor, 2026-12-10): from an open
   * maintenance card in the supervisor's scope, assign a Driver of the
   * supervisor's own branch to move that card's vehicle (to the workshop or
   * back). The task carries the vehicle and the card.
   */
  "tasks:assign-transport",
  /**
   * Vault (الخزنة, 2026-12-12): the organization's money ledger. Read the
   * balance, totals, allocations and full history; record deposits, expenses
   * and allocations; reverse a transaction. Admin only (and Developer).
   */
  "vault:manage",
  /**
   * Trip-start alerts (user decision 2026-12-17): every trip that starts, for any vehicle, is an
   * urgent notification (sound and pop-up) for the monitoring department (Follow-up Department).
   */
  "trips:start-alerts",
  /**
   * Decide a Worker's request for a further 15-minute hold on their task (user decision
   * 2026-12-20): Admin and Follow-up. The first hold of a task needs no approval.
   */
  "work:hold-decide",
  /**
   * Close another account's trip that has been open for more than 3 hours (monitoring department,
   * user decision 2026-12-20). The database closes every trip still open after 5 hours.
   */
  "trips:close",
  /**
   * My bank account (حسابي البنكي, user request 2026-12-22): the Maintenance Supervisor links their bank
   * account; the bank's texts (forwarded by the phone or pasted) record money in and out at once; they
   * add the invoice photo and purpose of each spending entry and record cash spending by hand.
   */
  "wallet:own",
  /**
   * Supervisors' bank accounts (2026-12-22): read every supervisor's received, spent and balance, every
   * entry with its invoice, and reverse an entry with a reason. Admin (and Developer).
   */
  "wallet:review",
  /**
   * Branch inventory (المخزون, 2026-12-22): the spare parts of the account's own server-held branch; add
   * items and record parts in and out (optionally on a maintenance card of the branch). Maintenance Supervisor
   * only: the Admin's read-only view of every branch (`inventory:view`) was removed (user decision 2026-12-23).
   */
  "inventory:manage",
  /**
   * Appeal a poor evaluation of one's own task (user decision 2026-12-22, M3): rejected tasks, and those
   * rated below the Admin's thresholds; within 7 days, one appeal a week (Sunday–Saturday, Riyadh). Worker.
   */
  "appeals:submit",
  /** Decide appeals (keep, modify or reopen for re-review) and set the appeal thresholds (2026-12-22). Admin only. */
  "appeals:decide",
  /**
   * Manage a person from their profile on the Admin branch page (user request 2026-12-23): edit their
   * work data (branch, shift, supervised vehicles; never personal data or the job title), remove them
   * from the branch, suspend, schedule deletion and restore (M4 rules of 2026-12-22). Admin only.
   */
  "accounts:manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * Each business role sees only its own dashboard. Admin may view another
 * account's pages only through "view as" (`accounts:view-as`, view only,
 * 2026-12-12); no role gains another role's permissions.
 *
 * Developer is the protected system-level role (system developer and technical
 * support). It is honored only for the designated account (see `resolveEffectiveRole`).
 */
/**
 * The Developer's permissions, listed one by one (user decision 2026-12-22, Admin/Developer
 * separation, step 1). The 49 permissions it held when it received "every permission":
 * nothing was removed then; `inventory:view` left the catalogue on 2026-12-23 (inventory is the
 * Maintenance Supervisor's only), leaving 48. A permission added later is NOT granted to the Developer unless the
 * user approves it by name; add it here only then.
 */
export const DEVELOPER_PERMISSIONS: readonly Permission[] = [
  "dashboard:admin", "dashboard:followup", "dashboard:supervisor", "dashboard:worker", "dashboard:driver", "dashboard:carwash", "dashboard:applications",
  "accounts:review", "accounts:view-as", "branches:manage", "communications:manage",
  "tracking:report", "tracking:manage", "tracking:geofences", "trips:monitor-drivers", "trips:monitor-staff", "drivers:view",
  "maintenance-photos:upload", "support:use", "support:manage", "reports:view", "reports:financial",
  "maintenance:manage", "workshops:manage", "trips:own", "fleet:view", "maintenance:request-update",
  "maintenance:extension-decide", "maintenance:extension-override", "delays:settings", "saved:use",
  "notifications:operational", "notifications:own", "work:submit", "work:review", "evaluations:manage", "fault-types:manage",
  "excellence:view", "tasks:assign", "tasks:assigned", "tasks:assign-transport", "vault:manage", "trips:start-alerts",
  "work:hold-decide", "trips:close", "wallet:own", "wallet:review", "inventory:manage",
];

export const ROLE_PERMISSIONS: Readonly<Record<SystemRoleKey, readonly Permission[]>> = {
  admin: ["dashboard:admin", "accounts:review", "accounts:view-as", "branches:manage", "communications:manage", "tracking:manage", "tracking:geofences", "trips:monitor-drivers", "trips:monitor-staff", "support:use", "reports:view", "reports:financial", "notifications:operational", "evaluations:manage", "tasks:assign", "vault:manage", "saved:use", "maintenance:extension-decide", "maintenance:extension-override", "delays:settings", "fault-types:manage", "work:hold-decide", "wallet:review", "appeals:decide", "accounts:manage", "excellence:view-all"],
  // Follow-up (2026-12-22): trips of Maintenance Supervisors and Workers only; Drivers moved to the Applications Department.
  followup: ["dashboard:followup", "communications:manage", "support:use", "tracking:manage", "tracking:geofences", "trips:monitor-staff", "fleet:view", "maintenance:request-update", "maintenance:extension-decide", "saved:use", "notifications:operational", "work:review", "trips:start-alerts", "work:hold-decide", "trips:close"],
  supervisor: ["dashboard:supervisor", "tracking:report", "maintenance-photos:upload", "communications:manage", "support:use", "maintenance:manage", "workshops:manage", "trips:own", "notifications:own", "tasks:assigned", "tasks:assign-transport", "wallet:own", "inventory:manage"],
  worker: ["dashboard:worker", "support:use", "work:submit", "trips:own", "tracking:report", "excellence:view", "notifications:own", "tasks:assigned", "communications:manage", "appeals:submit"],
  // Driver trips (user decision 2026-12-10): same concept as Worker, plus required odometer readings and a vehicle.
  driver: ["dashboard:driver", "support:use", "trips:own", "tracking:report", "notifications:own", "tasks:assigned", "communications:manage"],
  // Car Wash (user decision 2026-12-19): wash tasks like a Worker's (for the Workers of the Sakaka branches), no trips or excellence board.
  carwash: ["dashboard:carwash", "support:use", "work:submit", "notifications:own", "communications:manage"],
  // Applications Department (user request 2026-12-22): Drivers and their trips in every branch, read only for driver records; no money, fleet, or maintenance.
  applications: ["dashboard:applications", "communications:manage", "support:use", "tracking:manage", "trips:monitor-drivers", "trips:start-alerts", "trips:close", "notifications:operational", "drivers:view"],
  developer: DEVELOPER_PERMISSIONS,
};

/**
 * Field operations the Developer may look at but never perform (user decision 2026-12-22, R2):
 * the Developer keeps these permissions for cross-branch read-only monitoring, but the server
 * refuses every write under them (`authorize` without `readOnly`), so it never acts as a
 * Supervisor, Worker, or Driver, bypasses branch isolation, or creates records under their
 * responsibilities. Nothing was removed from its permission list.
 */
export const DEVELOPER_READ_ONLY_PERMISSIONS: readonly Permission[] = [
  "tracking:report", "maintenance-photos:upload", "maintenance:manage", "workshops:manage", "trips:own",
  "work:submit", "tasks:assigned", "tasks:assign-transport", "wallet:own", "inventory:manage",
];

/** Whether the role may perform (not only read) what the permission covers. */
export function mayWrite(role: SystemRoleKey | null, permission: Permission): boolean {
  return hasPermission(role, permission) && !(role === "developer" && DEVELOPER_READ_ONLY_PERMISSIONS.includes(permission));
}

export function isPermission(value: string): value is Permission {
  return PERMISSIONS.some((permission) => permission === value);
}

export function permissionsForRole(role: SystemRoleKey | null): readonly Permission[] {
  return role ? ROLE_PERMISSIONS[role] : [];
}

export function hasPermission(role: SystemRoleKey | null, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

/**
 * The travelers (by role) whose trips, tracking, alerts and road incidents this role monitors
 * (user decision 2026-12-22): Drivers with `trips:monitor-drivers`, Maintenance Supervisors and
 * Workers with `trips:monitor-staff`. Empty: nobody. Every trip surface filters through this, on
 * the server; the database applies the same split (`trip_monitor_role`, migration 20261222150000).
 */
export function travelerRolesFor(role: SystemRoleKey | null): readonly TravelerRole[] {
  return [
    ...(hasPermission(role, "trips:monitor-drivers") ? DRIVER_TRAVELER_ROLES : []),
    ...(hasPermission(role, "trips:monitor-staff") ? STAFF_TRAVELER_ROLES : []),
  ];
}

/** Whether a reader with these traveler roles monitors an account of `travelerRole` (unknown role: no). */
export function monitorsTraveler(scope: readonly TravelerRole[], travelerRole: string | null | undefined): boolean {
  return typeof travelerRole === "string" && scope.some((role) => role === travelerRole);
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
