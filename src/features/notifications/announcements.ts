import { DASHBOARD_KEYS, type DashboardKey } from "../../lib/roles";
import type { NotificationPriority } from "../../i18n/types";

/**
 * Announcements (user request 2026-12-27): an Admin writes a notification and sends it to chosen roles or to the
 * whole system. Pure rules, no I/O; sending is in `announcements-server.ts`.
 */

export const ANNOUNCEMENT_TITLE_MAX = 120;
export const ANNOUNCEMENT_BODY_MAX = 1000;

/** Who can be told: every role but the Developer, who has no notifications (user decision 2026-12-26). */
export const ANNOUNCEMENT_ROLES = DASHBOARD_KEYS;

export type Announcement = Readonly<{
  /** Made by the browser for one opened form: sending the same text again under it reaches nobody twice. */
  requestId: string;
  title: string;
  body: string | null;
  priority: NotificationPriority;
  /** Every role: the whole system. */
  roles: readonly DashboardKey[];
}>;

export type AnnouncementError = "title" | "body" | "audience" | "nobody" | "forbidden" | "failed";

/** The other active accounts of each role. */
export type AudienceCounts = Readonly<Record<DashboardKey, number>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAnnouncement(raw: unknown): { ok: true; value: Announcement } | { ok: false; error: AnnouncementError } {
  if (typeof raw !== "object" || raw === null) return { ok: false, error: "failed" };
  const { requestId, title, body, priority, roles } = raw as Record<string, unknown>;
  if (typeof requestId !== "string" || !UUID.test(requestId) || (priority !== "normal" && priority !== "urgent")) return { ok: false, error: "failed" };
  const heading = typeof title === "string" ? title.replace(/\s+/g, " ").trim() : "";
  if (heading === "" || heading.length > ANNOUNCEMENT_TITLE_MAX) return { ok: false, error: "title" };
  const text = typeof body === "string" ? body.replace(/\r\n?/g, "\n").trim() : "";
  if (text.length > ANNOUNCEMENT_BODY_MAX) return { ok: false, error: "body" };
  if (!Array.isArray(roles) || roles.length === 0 || !roles.every((role) => (ANNOUNCEMENT_ROLES as readonly unknown[]).includes(role))) return { ok: false, error: "audience" };
  return { ok: true, value: { requestId: requestId.toLowerCase(), title: heading, body: text || null, priority, roles: ANNOUNCEMENT_ROLES.filter((role) => roles.includes(role)) } };
}

export function isWholeSystem(roles: readonly DashboardKey[]): boolean {
  return ANNOUNCEMENT_ROLES.every((role) => roles.includes(role));
}

/** How many people the chosen roles hold; null while the counts are not known. */
export function audienceSize(roles: readonly DashboardKey[], counts: AudienceCounts | null): number | null {
  return counts && roles.reduce((sum, role) => sum + counts[role], 0);
}
