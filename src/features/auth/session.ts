import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { SystemRoleKey } from "@/lib/roles";
import { recordDeveloperActivity } from "./developer-activity";
import { hasPermission, permissionsForRole, resolveEffectiveRole, type Permission } from "./permissions";
import { getRoleHomePath, loginPath } from "./routes";
import { readAccountProfile, type AccountProfile } from "./profile";
import { isInternalEmail } from "../registration/model";

/**
 * Server-side authentication and authorization (data access layer).
 *
 * Every protected page, Server Action, and Route Handler authorizes here.
 * The proxy only performs an optimistic redirect; hiding UI is never
 * authorization. Identity is validated with Supabase Auth (`getUser()`), and
 * the role comes from server-controlled `app_metadata`.
 */

/** Minimal user data that is safe to pass to Client Components. */
export type CurrentUser = Readonly<{
  id: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  role: SystemRoleKey | null;
  profile: AccountProfile | null;
  /**
   * The account's branch as held by the server (`app_metadata.branch_id`,
   * which users cannot change). Use this, never `profile.branchId`, to scope
   * branch data. null until the profile names a branch.
   */
  branchId: string | null;
  permissions: readonly Permission[];
}>;

export type AuthorizationResult =
  | { ok: true; user: CurrentUser & { role: SystemRoleKey } }
  | { ok: false; reason: "unauthenticated" | "forbidden" };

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

/** The authenticated user, or null. Memoized per render pass. */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const role = effectiveRoleOf(data.user);
  const fullName = data.user.user_metadata?.full_name;
  const name = typeof fullName === "string" && fullName.trim() ? fullName.trim() : null;
  // The Auth phone, else the mobile number the account registered with (set by the server at approval).
  const contactPhone = data.user.app_metadata?.contact_phone;
  const phone = [data.user.phone, contactPhone].find((value): value is string => typeof value === "string" && value.trim() !== "")?.trim() ?? null;
  return {
    id: data.user.id,
    // Internal sign-in addresses (accounts registered without an email) are never shown.
    email: isInternalEmail(data.user.email) ? null : (data.user.email ?? null),
    phone,
    name,
    role,
    profile: readAccountProfile(data.user.user_metadata),
    branchId: serverBranchId(data.user.app_metadata),
    permissions: permissionsForRole(role),
  };
});

export async function getCurrentRole(): Promise<SystemRoleKey | null> {
  return (await getCurrentUser())?.role ?? null;
}

/** Non-throwing check for Server Actions and Route Handlers. */
export async function authorize(permission?: Permission): Promise<AuthorizationResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, reason: "unauthenticated" };
  // A signed-in account without an approved role has no access at all.
  if (!user.role) return { ok: false, reason: "forbidden" };
  if (permission && !hasPermission(user.role, permission)) return { ok: false, reason: "forbidden" };
  if (user.role === "developer") await recordDeveloperActivity(user.id, { kind: "authorization", permission: permission ?? null });
  return { ok: true, user: { ...user, role: user.role } };
}

/**
 * For pages and layouts: returns the user or redirects.
 * Unauthenticated → login (with a safe return path). Signed in without an
 * approved role → login with an explanatory notice. Missing permission → the
 * user's own dashboard, so a role can never open another role's page.
 */
export async function requireUser(locale: Locale, options?: { permission?: Permission; returnTo?: string; allowIncompleteProfile?: boolean }) {
  const result = await authorize(options?.permission);
  if (result.ok) {
    if (result.user.role !== "developer" && !result.user.profile && !options?.allowIncompleteProfile) {
      redirect(getLocalizedPath(locale, "account-profile"));
    }
    return result.user;
  }

  const user = await getCurrentUser();
  if (!user) redirect(loginPath(locale, { next: options?.returnTo }));
  if (!user.role) redirect(loginPath(locale, { error: "noRole" }));
  redirect(getRoleHomePath(locale, user.role));
}

/** For Route Handlers: a JSON 401/403 response, or the authorized user. */
export async function authorizeRequest(permission?: Permission): Promise<
  { ok: true; user: CurrentUser & { role: SystemRoleKey } } | { ok: false; response: NextResponse }
> {
  const result = await authorize(permission);
  if (result.ok) return result;
  const status = result.reason === "unauthenticated" ? 401 : 403;
  return {
    ok: false,
    response: NextResponse.json(
      { error: result.reason === "unauthenticated" ? "Authentication required" : "Forbidden" },
      { status, headers: { "Cache-Control": "private, no-store" } },
    ),
  };
}
