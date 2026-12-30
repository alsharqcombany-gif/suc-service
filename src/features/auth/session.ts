import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { isAuthRetryableFetchError, type User } from "@supabase/supabase-js";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatPhone } from "@/lib/phone";
import type { SystemRoleKey } from "@/lib/roles";
import { recordDeveloperActivity } from "./developer-activity";
import { hasPermission, mayWrite, permissionsForRole, resolveEffectiveRole, type Permission } from "./permissions";
import { getRoleHomePath, loginPath } from "./routes";
import { readAccountProfile, type AccountProfile } from "./profile";
import { isInternalEmail } from "../registration/model";
import { decodeViewAs, isBannedUntil, isViewAsRole, isViewReferer, VIEW_AS_COOKIE, VIEW_AS_EXIT_PATH, VIEW_AS_HEADER } from "../view-as/model";
import { accountDisplayName } from "./display-name";
import { avatarUrlOf } from "../avatars/model";
import { readTourState, type TourState } from "../tour/model";
import { limitedByActiveTask } from "../availability/model";
import { loadTaskLock } from "../availability/server";
import { worksInMaintenance } from "../controls/model";
import { loadControls } from "../controls/server";
import { pendingTerms } from "../terms/pending";

/**
 * Server-side authentication and authorization (data access layer).
 *
 * Every protected page, Server Action, and Route Handler authorizes here.
 * The proxy only performs an optimistic redirect; hiding UI is never
 * authorization. Identity is validated with Supabase Auth (`getUser()`), and
 * the role comes from server-controlled `app_metadata`.
 *
 * "View as" (`features/view-as`): in the view tab (an address under `/view`,
 * or an API call made from one) of an Admin or the Developer,
 * `getCurrentUser()` is the viewed account (with `viewedBy` set)
 * so every page shows exactly its data, and every change is refused:
 * `authorize()` rejects Server Actions and `authorizeRequest()` rejects route
 * handlers unless the caller declares itself `readOnly`.
 * `getSignedInUser()` is always the real signed-in account.
 *
 * Active task (user request 2026-12-20): while a Worker or Driver has one,
 * `authorize()` refuses them everything except callers that declare
 * `duringTask` (their task card and the actions on it), so a new page, action
 * or route is closed to them by default. Pages send them to their task card.
 *
 * Maintenance (user request 2026-12-28): while the Developer has closed the
 * system, `authorize()` refuses everyone but the Admin and the Developer.
 *
 * Terms (user request 2026-12-30): an account that has not agreed to the
 * current terms is refused everything here, whatever its role, and so is
 * whatever it does through "view as". Code that reads `getSignedInUser()`
 * instead of `authorize()` must use `getAgreedUser()`.
 */


/** Minimal user data that is safe to pass to Client Components. */
export type CurrentUser = Readonly<{
  id: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  /** Address of the profile picture; null = none (initials show). */
  avatarUrl: string | null;
  role: SystemRoleKey | null;
  profile: AccountProfile | null;
  /**
   * The account's branch as held by the server (`app_metadata.branch_id`,
   * which users cannot change). Use this, never `profile.branchId`, to scope
   * branch data. null until the profile names a branch.
   */
  branchId: string | null;
  permissions: readonly Permission[];
  /** How far the account is in its first-use tour (`features/tour`); null: it was there before the tour. Display only. */
  tour: TourState | null;
  /** Set while an Admin or the Developer views this account (view only): the real signed-in account. */
  viewedBy?: Readonly<{ id: string; name: string | null }>;
}>;

export type AuthorizeOptions = Readonly<{
  /**
   * The caller only reads (a polling Server Action, a GET route handler). Only
   * read-only callers are served while viewing another account; everything
   * else is refused, so a new action is view-safe by default.
   */
  readOnly?: boolean;
  /**
   * The caller serves the task card itself (finish, hold, accept, the task's trip, location). Only these
   * answer a Worker or Driver who has an active task.
   */
  duringTask?: boolean;
  /** Also answered while the system is closed for maintenance: the locations of a trip already under way, which would be lost. */
  duringMaintenance?: boolean;
  /** Also answered before the terms are agreed to: the locations of a trip already under way. The caller checks that there is one. */
  beforeTerms?: boolean;
}>;

export type AuthorizationResult =
  | { ok: true; user: CurrentUser & { role: SystemRoleKey } }
  | { ok: false; reason: "unauthenticated" | "forbidden" | "activeTask" | "unavailable" | "maintenance" | "terms" };

/** The Auth server could not be reached or did not answer in time: who is asking is unknown, which is not "signed out". */
export class AuthUnavailableError extends Error {
  constructor() {
    super("The Auth server did not answer");
    this.name = "AuthUnavailableError";
  }
}

/** The Developer closed the system. The proxy shows the maintenance page; this is for the seconds until it has read the switch. */
export class MaintenanceError extends Error {
  constructor() {
    super("The system is closed for maintenance");
    this.name = "MaintenanceError";
  }
}

/**
 * The role a Supabase user effectively holds. The protected Developer role is
 * honored only for the account whose email is the server-only DEVELOPER_EMAIL.
 */
export function effectiveRoleOf(user: { email?: string | null; app_metadata?: unknown }): SystemRoleKey | null {
  return resolveEffectiveRole(user, process.env.DEVELOPER_EMAIL);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The server-held branch id from Supabase `app_metadata` (written only by the server), or null. */
export function serverBranchId(appMetadata: unknown): string | null {
  if (!appMetadata || typeof appMetadata !== "object") return null;
  const value = (appMetadata as Record<string, unknown>).branch_id;
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

function toCurrentUser(user: User): CurrentUser {
  const role = effectiveRoleOf(user);
  const name = accountDisplayName(user);
  // The Auth phone, else the mobile number the account registered with (set by the server at approval).
  const contactPhone = user.app_metadata?.contact_phone;
  const heldPhone = [user.phone, contactPhone].find((value): value is string => typeof value === "string" && value.trim() !== "");
  return {
    id: user.id,
    // Internal sign-in addresses (accounts registered without an email) are never shown.
    email: isInternalEmail(user.email) ? null : (user.email ?? null),
    phone: heldPhone ? formatPhone(heldPhone) : null,
    name,
    avatarUrl: avatarUrlOf(user),
    role,
    profile: readAccountProfile(user.user_metadata),
    branchId: serverBranchId(user.app_metadata),
    permissions: permissionsForRole(role),
    tour: readTourState(user.app_metadata),
  };
}

/** The real signed-in account (never the viewed one), or null. Throws `AuthUnavailableError`. Memoized per render pass. */
export const getSignedInUser = cache(async (): Promise<CurrentUser | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (isAuthRetryableFetchError(error)) throw new AuthUnavailableError();
  if (error || !data.user) return null;
  return toCurrentUser(data.user);
});

/** `getSignedInUser()`, or null while that account has not agreed to the terms (or it cannot be checked). */
export async function getAgreedUser(): Promise<CurrentUser | null> {
  const user = await getSignedInUser();
  return user && (await pendingTerms(user.id)) === null ? user : null;
}

/**
 * The request belongs to the view tab: a page or action the proxy marked
 * (address under `/view`), or an API route called from such a page. Other tabs
 * share the cookie but are never a view.
 */
export const isViewTabRequest = cache(async (): Promise<boolean> => {
  const requestHeaders = await headers();
  return requestHeaders.get(VIEW_AS_HEADER) === "1" || isViewReferer(requestHeaders.get("referer"), requestHeaders.get("host"));
});

function isBanned(user: User, now: number): boolean {
  return isBannedUntil((user as { banned_until?: unknown }).banned_until, now);
}

/**
 * The account being viewed, or null. Honored only while the real signed-in
 * account is the cookie's actor and holds `accounts:view-as`, and the target
 * still holds the viewable role the cookie names and is not banned.
 */
const getViewedUser = cache(async (): Promise<CurrentUser | null> => {
  if (!(await isViewTabRequest())) return null;
  const now = Date.now();
  const ticket = decodeViewAs((await cookies()).get(VIEW_AS_COOKIE)?.value, now);
  if (!ticket) return null;
  const actor = await getSignedInUser();
  if (!actor?.role || actor.id.toLowerCase() !== ticket.actorId || !hasPermission(actor.role, "accounts:view-as")) return null;
  const { data, error } = await createSupabaseAdminClient().auth.admin.getUserById(ticket.targetId);
  // Never fall back to the viewer's own data because the viewed account could not be read.
  if (isAuthRetryableFetchError(error)) throw new AuthUnavailableError();
  if (error || !data.user || isBanned(data.user, now)) return null;
  const target = toCurrentUser(data.user);
  if (!isViewAsRole(target.role) || target.role !== ticket.role) return null;
  return { ...target, viewedBy: { id: actor.id, name: actor.name } };
});

/**
 * The account the request acts for: the viewed account while viewing,
 * otherwise the signed-in account; null when signed out. Memoized per render pass.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => (await getViewedUser()) ?? (await getSignedInUser()));

/** True while the request shows another account (view only). Data layers use it to skip read marks. */
export async function isViewingAs(): Promise<boolean> {
  return Boolean((await getCurrentUser())?.viewedBy);
}

/** Whether an active task limits this account to its task card (also when that could not be checked). Never while it is viewed by another account. */
export async function isLimitedToTask(user: Pick<CurrentUser, "id" | "role" | "viewedBy">): Promise<boolean> {
  if (user.viewedBy || !limitedByActiveTask(user.role)) return false;
  return (await loadTaskLock(user.id))?.length !== 0;
}

export async function getCurrentRole(): Promise<SystemRoleKey | null> {
  return (await getCurrentUser())?.role ?? null;
}

/**
 * Non-throwing check for Server Actions, Route Handlers, and server loaders.
 * While viewing another account, a Server Action is refused unless it is
 * `readOnly` (rendering a page is a read and is served).
 */
export async function authorize(permission?: Permission, options?: AuthorizeOptions): Promise<AuthorizationResult> {
  let user: CurrentUser | null;
  try {
    user = await getCurrentUser();
  } catch (error) {
    if (error instanceof AuthUnavailableError) return { ok: false, reason: "unavailable" };
    throw error;
  }
  if (!user) return { ok: false, reason: "unauthenticated" };
  // A signed-in account without an approved role has no access at all.
  if (!user.role) return { ok: false, reason: "forbidden" };
  // A viewed account is looked at by an Admin or the Developer, who stay in.
  if (!options?.duringMaintenance && !user.viewedBy && !worksInMaintenance(user.role) && (await loadControls()).maintenance) return { ok: false, reason: "maintenance" };
  if (!options?.beforeTerms) {
    // The person at the screen: the viewer, not the viewed account.
    const pending = await pendingTerms(user.viewedBy?.id ?? user.id).catch(() => undefined);
    if (pending !== null) return { ok: false, reason: pending === undefined ? "unavailable" : "terms" };
  }
  // The view tab never changes anything, even when its view is no longer valid.
  if (!options?.readOnly && (user.viewedBy || (await isViewTabRequest())) && (await headers()).has("next-action")) return { ok: false, reason: "forbidden" };
  if (permission && !hasPermission(user.role, permission)) return { ok: false, reason: "forbidden" };
  // Developer: field operations are read-only (R2, 2026-12-22).
  if (permission && !options?.readOnly && !mayWrite(user.role, permission)) return { ok: false, reason: "forbidden" };
  if (!options?.duringTask && (await isLimitedToTask(user))) return { ok: false, reason: "activeTask" };
  if (user.role === "developer") await recordDeveloperActivity(user.id, { kind: "authorization", permission: permission ?? null });
  return { ok: true, user: { ...user, role: user.role } };
}

/**
 * For pages and layouts: returns the user or redirects.
 * Unauthenticated → login (with a safe return path). Signed in without an
 * approved role → login with an explanatory notice. Missing permission → the
 * user's own dashboard, so a role can never open another role's page. An
 * active task → `/`, which shows only the task card (`duringTask`).
 */
export async function requireUser(locale: Locale, options?: { permission?: Permission; returnTo?: string; allowIncompleteProfile?: boolean; duringTask?: boolean }) {
  // Rendering a page only reads.
  const result = await authorize(options?.permission, { readOnly: true, duringTask: options?.duringTask });
  if (result.ok) {
    // A viewed account without a profile is shown as is; the profile form is its owner's to fill.
    if (result.user.role !== "developer" && !result.user.profile && !result.user.viewedBy && !options?.allowIncompleteProfile
      // The profile page is closed during an active task too: the task card comes first.
      && !(options?.duringTask && (await isLimitedToTask(result.user)))) {
      redirect(getLocalizedPath(locale, "account-profile"));
    }
    return result.user;
  }
  // Shown by `app/[locale]/error.tsx`; sending the person to sign in would be wrong.
  if (result.reason === "unavailable") throw new AuthUnavailableError();
  if (result.reason === "maintenance") throw new MaintenanceError();
  // The proxy shows it in place of every page; this is for the moments before it knows.
  if (result.reason === "terms") redirect(getLocalizedPath(locale, "agreement"));

  // A view that is no longer valid (expired, account changed) or a page the
  // viewed account may not open: leave the view rather than redirect in a loop.
  if (await isViewTabRequest()) redirect(VIEW_AS_EXIT_PATH);
  const user = await getCurrentUser();
  if (!user) redirect(loginPath(locale, { next: options?.returnTo }));
  if (!user.role) redirect(loginPath(locale, { error: "noRole" }));
  redirect(getRoleHomePath(locale, user.role));
}

/**
 * For Route Handlers: a JSON 401/403 response, or the authorized user.
 * While viewing another account only `readOnly` handlers are served.
 */
export async function authorizeRequest(permission?: Permission, options?: AuthorizeOptions): Promise<
  { ok: true; user: CurrentUser & { role: SystemRoleKey } } | { ok: false; response: NextResponse }
> {
  const result = await authorize(permission, options);
  if (result.ok && !options?.readOnly && (result.user.viewedBy || (await isViewTabRequest()))) {
    return { ok: false, response: NextResponse.json({ error: "View only" }, { status: 403, headers: { "Cache-Control": "private, no-store" } }) };
  }
  if (result.ok) return result;
  const status = result.reason === "unauthenticated" ? 401 : result.reason === "unavailable" || result.reason === "maintenance" ? 503 : 403;
  return {
    ok: false,
    response: NextResponse.json(
      { error: result.reason === "unauthenticated" ? "Authentication required" : result.reason === "activeTask" || result.reason === "maintenance" || result.reason === "terms" ? result.reason : result.reason === "unavailable" ? "Unavailable" : "Forbidden" },
      { status, headers: { "Cache-Control": "private, no-store" } },
    ),
  };
}
