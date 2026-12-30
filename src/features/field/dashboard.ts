import { dashboardPermission, hasPermission, type Permission } from "../auth/permissions";
import type { FieldRoleKey, SystemRoleKey } from "../../lib/roles";

/**
 * The shared field-staff dashboard (Worker, Driver and Car Wash).
 *
 * Both roles use one layout, one sidebar, and the same pages. What differs is
 * declared here, once: each sidebar page and dashboard panel names the
 * permission it needs and, when it belongs to one role only, the dashboards it
 * appears on. Add a role-specific page or panel by adding an entry with
 * `dashboards`; never by checking role names in pages or components.
 *
 * This only decides what to show. Every page, action, and API route still
 * authorizes on the server with its own permission check.
 */

type Gate = Readonly<{
  /** `"own-dashboard"` is the viewed dashboard's own permission (`dashboard:worker`, `dashboard:driver`). */
  permission: Permission | "own-dashboard";
  /** Limit the entry to these dashboards; omitted = shared by every field role. */
  dashboards?: readonly FieldRoleKey[];
}>;

export const FIELD_PAGE_KEYS = ["dashboard", "work", "excellence", "trips", "vehicle", "communications", "notifications", "support"] as const;
export type FieldPageKey = (typeof FIELD_PAGE_KEYS)[number];

const FIELD_PAGES: Readonly<Record<FieldPageKey, Gate>> = {
  dashboard: { permission: "own-dashboard" },
  // Car Wash (2026-12-19): the same tasks page, for wash tasks.
  work: { permission: "work:submit", dashboards: ["worker", "carwash"] },
  excellence: { permission: "excellence:view", dashboards: ["worker"] },
  // Not on the Car Wash dashboard (user decision 2026-12-19).
  // The Worker's trips are listed on "My work" (user request 2026-12-30); `/trips` leads there.
  trips: { permission: "own-dashboard", dashboards: ["driver"] },
  // Removed from the Driver sidebar at the user's request (2026-12-12); no dashboard lists it, so its route redirects home.
  vehicle: { permission: "own-dashboard", dashboards: [] },
  // Communications (user request 2026-12-17): Worker and Driver chat too, within their branch.
  communications: { permission: "communications:manage" },
  notifications: { permission: "own-dashboard" },
  support: { permission: "support:use" },
};

export const FIELD_PANEL_KEYS = ["work-reports", "driver-trips"] as const;
export type FieldPanelKey = (typeof FIELD_PANEL_KEYS)[number];

const FIELD_PANELS: Readonly<Record<FieldPanelKey, Gate>> = {
  /** Worker dashboard body: own task summary, today's tasks, assigned tasks, and the add-task (log completed work) dialog. */
  "work-reports": { permission: "work:submit", dashboards: ["worker", "carwash"] },
  /** Driver dashboard body (2026-12-10): trip summary, assigned tasks with "Start trip", ongoing trip, history. */
  "driver-trips": { permission: "trips:own", dashboards: ["driver"] },
};

function allowed(gate: Gate, dashboard: FieldRoleKey, viewer: SystemRoleKey | null): boolean {
  if (gate.dashboards && !gate.dashboards.includes(dashboard)) return false;
  return hasPermission(viewer, gate.permission === "own-dashboard" ? dashboardPermission(dashboard) : gate.permission);
}

/** Sidebar pages, in order, for a viewer on a field dashboard. */
export function fieldNavigation(dashboard: FieldRoleKey, viewer: SystemRoleKey | null): FieldPageKey[] {
  return FIELD_PAGE_KEYS.filter((page) => allowed(FIELD_PAGES[page], dashboard, viewer));
}

/**
 * Role-specific live panels on a field dashboard. The dashboard decides which
 * panels exist; the viewer's permissions decide which load (the Developer
 * viewing the Worker dashboard sees the Worker's panels, never the reverse).
 */
export function fieldPanels(dashboard: FieldRoleKey, viewer: SystemRoleKey | null): FieldPanelKey[] {
  return FIELD_PANEL_KEYS.filter((panel) => allowed(FIELD_PANELS[panel], dashboard, viewer));
}
