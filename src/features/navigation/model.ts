import { hasPermission, type Permission } from "../auth/permissions";
import type { SystemRoleKey } from "../../lib/roles";
import type { LiveArea, LiveSignal } from "../live/model";

/**
 * Sidebar badges (user request 2026-12-17): one number beside a navigation item
 * when that page holds new items, pending actions or a live status the reader
 * must know about. Unread notifications and messages come from the
 * notifications pulse (`FeedPulse`), not from here.
 *
 * Counting rules (each item is counted once, in one badge):
 * - `support`: tickets with activity the reader has not seen (unchanged rule).
 * - `accountRequests`: registration requests still open (pending or being
 *   approved) for a requestable role — the Accounts tab of Notifications (the
 *   Developer's Users page).
 * - `delayedVehicles`: vehicles with an unresolved delay, per branch — the
 *   sum of the Branches page's "delayed vehicles" column.
 * - `onTheRoad`: accounts with an open trip (one open trip per account) — the
 *   people the Trips map shows as travelling now, among the travelers the
 *   reader monitors (Drivers: Applications; Supervisors, Workers: Follow-up).
 * - `vehiclesNeedingAction`: vehicles whose open card is past due or that are
 *   flagged for follow-up — the Vehicles page's "needs action" figure.
 * - `lateWorkshops`: active workshops holding a past-due open card in the
 *   reader's scope — the workshops pages' "late" state.
 * - `openCards`: the Supervisor's open maintenance cards (unchanged rule).
 * - `pendingReviews`: finished worker tasks awaiting review (status pending).
 * - `evaluationRequests`: open re-evaluation requests from Workers, waiting for
 *   the Admin's decision — the Re-evaluation requests page.
 * - `systemEvents`: notifications about the system itself the Developer has not
 *   read (2026-12-28) — the Developer's Notifications page.
 * - `newTasks`: tasks assigned to the reader (responsible or backup) not yet
 *   started — the dashboard's "Tasks assigned to me".
 */
export const NAV_BADGE_KEYS = [
  "support",
  "accountRequests",
  "delayedVehicles",
  "onTheRoad",
  "vehiclesNeedingAction",
  "lateWorkshops",
  "openCards",
  "pendingReviews",
  "evaluationRequests",
  "newTasks",
  "systemEvents",
] as const;
export type NavBadgeKey = (typeof NAV_BADGE_KEYS)[number];

/** Counts for the reader's sidebar; a key is absent when the role does not show it, null when it could not be loaded. */
export type NavBadges = Partial<Readonly<Record<NavBadgeKey, number | null>>>;

/** The permission each badge needs (any one of a list), checked on the server with the session's role. */
const BADGE_PERMISSION: Readonly<Record<NavBadgeKey, Permission | readonly Permission[]>> = {
  support: "support:use",
  accountRequests: "accounts:review",
  delayedVehicles: "branches:manage",
  onTheRoad: "tracking:manage",
  vehiclesNeedingAction: "fleet:view",
  // Follow-up sees every branch's workshops; the Supervisor those of its own cards.
  lateWorkshops: ["fleet:view", "maintenance:manage"],
  openCards: "maintenance:manage",
  pendingReviews: "work:review",
  evaluationRequests: "appeals:decide",
  newTasks: "tasks:assigned",
  // Held by the Developer alone.
  systemEvents: "support:manage",
};

/**
 * The badges each role's sidebar shows. Only these are counted, so a role
 * never pays for a badge it has no navigation item for (the Developer's
 * sidebar counts only Notifications, Users and Support).
 */
const ROLE_BADGES: Readonly<Record<SystemRoleKey, readonly NavBadgeKey[]>> = {
  // Branches has no count (user request 2026-12-17): `delayedVehicles` is not shown, so it is not counted.
  admin: ["support", "accountRequests", "onTheRoad", "evaluationRequests"],
  developer: ["support", "accountRequests", "systemEvents"],
  followup: ["support", "onTheRoad", "vehiclesNeedingAction", "lateWorkshops", "pendingReviews"],
  supervisor: ["support", "openCards", "lateWorkshops", "newTasks"],
  worker: ["support", "newTasks"],
  driver: ["support", "newTasks"],
  // Car Wash (2026-12-19): no assigned tasks, so no dashboard badge.
  carwash: ["support"],
  // Applications Department (2026-12-22): Drivers on a trip now.
  applications: ["support", "onTheRoad"],
};

/** Badges to count for a role: shown in its sidebar and allowed by its permissions. */
export function navBadgeKeys(role: SystemRoleKey | null): NavBadgeKey[] {
  if (!role) return [];
  return ROLE_BADGES[role].filter((key) => {
    const needed = BADGE_PERMISSION[key];
    return typeof needed === "string" ? hasPermission(role, needed) : needed.some((permission) => hasPermission(role, permission));
  });
}

/** The badges a kind of change can move (live updates). Areas without an entry move none. */
const AREA_BADGES: Readonly<Partial<Record<LiveArea, readonly NavBadgeKey[]>>> = {
  support: ["support"],
  accounts: ["accountRequests"],
  trips: ["onTheRoad"],
  fleet: ["vehiclesNeedingAction", "lateWorkshops", "openCards"],
  work: ["pendingReviews"],
  appeals: ["evaluationRequests"],
  tasks: ["newTasks"],
  system: ["systemEvents"],
};
export const BADGE_AREAS = Object.keys(AREA_BADGES) as LiveArea[];

/** The role's badges these changes can move; null: all of them. */
export function badgesOf(role: SystemRoleKey | null, signals: readonly LiveSignal[] | null): NavBadgeKey[] {
  const shown = navBadgeKeys(role);
  if (signals === null) return shown;
  const moved = new Set(signals.flatMap((signal) => AREA_BADGES[signal.area] ?? []));
  return shown.filter((key) => moved.has(key));
}

/** The text of a badge: nothing at zero, "99+" above 99. */
export function badgeText(value: number | null | undefined): string | null {
  if (!value || value < 0) return null;
  return value > 99 ? "99+" : String(value);
}

export type LateCard = Readonly<{ vehicleId: string | null; centerId: string | null }>;

/**
 * From the open cards already past due: vehicles needing action (a past-due
 * open card, or flagged `needs_follow_up`) and late workshops (active ones
 * holding a past-due open card). Each vehicle and workshop counts once.
 */
export function lateFleetCounts(
  pastDueOpenCards: readonly LateCard[],
  flaggedVehicleIds: readonly string[],
  activeCenterIds: ReadonlySet<string>,
): Readonly<{ vehiclesNeedingAction: number; lateWorkshops: number }> {
  const vehicles = new Set(flaggedVehicleIds);
  const workshops = new Set<string>();
  for (const card of pastDueOpenCards) {
    if (card.vehicleId) vehicles.add(card.vehicleId);
    if (card.centerId && activeCenterIds.has(card.centerId)) workshops.add(card.centerId);
  }
  return { vehiclesNeedingAction: vehicles.size, lateWorkshops: workshops.size };
}

/** Sum of a per-branch count map (the Branches page column), or null when it could not be loaded. */
export function sumCounts(counts: ReadonlyMap<string, number> | null): number | null {
  if (!counts) return null;
  let total = 0;
  for (const value of counts.values()) total += value;
  return total;
}
