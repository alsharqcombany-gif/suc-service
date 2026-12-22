import type { SystemRoleKey } from "../../lib/roles";
import { hasPermission } from "../auth/permissions";

/**
 * "View as" (تبديل الحساب, user decision 2026-12-12): an Admin or the
 * Developer (`accounts:view-as`) opens the app as a Follow-up, Maintenance
 * Supervisor, Worker, or Driver account to see exactly what that person sees.
 * View only: the server refuses every change while it is on (see
 * `features/auth/session.ts`).
 *
 * The cookie is not a credential and is not signed. It only names the view;
 * the server honors it when the real signed-in account is the cookie's actor,
 * still holds `accounts:view-as`, and the target is still an eligible account.
 * Tampering can only point the actor at another account they could already
 * choose in the dialog.
 *
 * The view opens in its own browser tab (user request 2026-12-12) while the
 * viewer's tab stays theirs. Cookies are shared by every tab, so the cookie
 * alone never switches identity: a request is a view only when its address is
 * under `/view` (the proxy strips the prefix and marks the request with
 * `VIEW_AS_HEADER`), or, for API routes the proxy does not see, when it comes
 * from a `/view` page (Referer). Links inside the view tab are ordinary app
 * paths; the proxy redirects a request made from a `/view` page to the same
 * path under `/view`, so the tab stays in the view.
 */

export const VIEW_AS_COOKIE = "suc-view-as";

/** Ends a view and returns to the viewer's own dashboard (a GET, so a stale view can always be left). */
export const VIEW_AS_EXIT_PATH = "/api/view-as/exit";

/** Address prefix of the view tab: `/view/trips` shows the viewed account's `/trips`. */
export const VIEW_AS_PREFIX = "/view";

/** Request header the proxy sets on `/view` requests (and strips from every other request). */
export const VIEW_AS_HEADER = "x-suc-view-as";

/** The app path inside the view prefix (`/view/trips` → `/trips`, `/view` → `/`), or null outside it. */
export function stripViewPrefix(pathname: string): string | null {
  if (pathname === VIEW_AS_PREFIX) return "/";
  return pathname.startsWith(`${VIEW_AS_PREFIX}/`) ? pathname.slice(VIEW_AS_PREFIX.length) : null;
}

export function withViewPrefix(path: string): string {
  // Next drops trailing slashes, so the view tab's home is `/view`.
  return path === "/" ? VIEW_AS_PREFIX : `${VIEW_AS_PREFIX}${path}`;
}

/** The request comes from a page of the view tab: a same-host Referer under `/view`. */
export function isViewReferer(referer: string | null, host: string | null): boolean {
  if (!referer || !host) return false;
  try {
    const url = new URL(referer);
    return url.host === host && stripViewPrefix(url.pathname) !== null;
  } catch {
    return false;
  }
}

/** Roles that can be viewed. Admin and Developer accounts never can. */
export const VIEW_AS_ROLES = ["followup", "supervisor", "worker", "driver", "carwash", "applications"] as const;
export type ViewAsRole = (typeof VIEW_AS_ROLES)[number];

/** A view ends on its own after this long; starting it again is one click. */
export const VIEW_AS_MAX_AGE_SECONDS = 2 * 60 * 60;

export type ViewAsTicket = Readonly<{ actorId: string; targetId: string; role: ViewAsRole; expiresAt: number }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isViewAsRole(value: unknown): value is ViewAsRole {
  return typeof value === "string" && (VIEW_AS_ROLES as readonly string[]).includes(value);
}

export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function encodeViewAs(ticket: ViewAsTicket): string {
  return ["v1", ticket.actorId, ticket.targetId, ticket.role, String(ticket.expiresAt)].join(".");
}

/** The cookie's view, or null when it is malformed, expired, or names the actor themself. */
export function decodeViewAs(value: string | undefined, now: number): ViewAsTicket | null {
  if (!value) return null;
  const [version, actorId, targetId, role, expires, ...rest] = value.split(".");
  if (version !== "v1" || rest.length > 0) return null;
  if (!isAccountId(actorId) || !isAccountId(targetId) || actorId.toLowerCase() === targetId.toLowerCase()) return null;
  if (!isViewAsRole(role)) return null;
  const expiresAt = Number(expires);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
  return { actorId: actorId.toLowerCase(), targetId: targetId.toLowerCase(), role, expiresAt };
}

/**
 * The cookie's view applies to this session: its actor is the signed-in
 * account, which may view accounts. Routing only (the JWT role); pages
 * re-check everything on the server.
 */
export function viewAsActive(sessionUserId: string | null, sessionRole: SystemRoleKey | null, ticket: ViewAsTicket | null): ticket is ViewAsTicket {
  if (!ticket || !sessionUserId || ticket.actorId !== sessionUserId.toLowerCase()) return false;
  return Boolean(sessionRole && hasPermission(sessionRole, "accounts:view-as"));
}

/** Supabase `banned_until`: the account is banned while it lies in the future. */
export function isBannedUntil(until: unknown, now: number): boolean {
  return typeof until === "string" && Date.parse(until) > now;
}

export type ViewAsCandidate = Readonly<{ id: string; name: string; role: ViewAsRole; branchId: string | null }>;
