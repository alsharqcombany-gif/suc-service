import { createServerClient } from "@supabase/ssr";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { applySessionCookiePolicy, REMEMBER_ME_COOKIE, shouldPersistSession } from "./cookie-policy";
import { getSupabasePublicEnv } from "./env";
import { fetchWithTimeout } from "./timeout";
import { resolveEffectiveRole } from "@/features/auth/permissions";
import type { SystemRoleKey } from "@/lib/roles";

const AUTH_COOKIE_PATTERN = /^sb-.+-auth-token(\.\d+)?$/;

export type SessionUpdate = Readonly<{
  /** Response carrying any refreshed auth cookies. Read it after the update completes. */
  response: NextResponse;
  /** Verified JWT subject, or null when there is no valid session. */
  userId: string | null;
  /** True when the request carried Supabase auth cookies (used to detect expired sessions). */
  hadSessionCookie: boolean;
  /** The Auth server could not be reached, so whether the visitor is signed in is unknown (never "signed out"). */
  unavailable: boolean;
  /**
   * Role from the verified JWT's `app_metadata`. Used only to pick which page a
   * clean URL renders; pages re-authorize with `getUser()` on the server.
   */
  role: SystemRoleKey | null;
  /**
   * Confirms the session with the Auth server (`getUser()`); when it was revoked although its JWT
   * is still valid (account deactivated, sign-out elsewhere, refresh token reuse), signs out
   * locally so the response clears the auth cookies, and returns false. Costs a network call:
   * used only where trusting the JWT alone could loop (see proxy.ts).
   */
  confirmUser: () => Promise<boolean>;
}>;

/**
 * Refreshes the Supabase session on every proxied request and forwards the
 * refreshed cookies to both the app (request) and the browser (response).
 * `getClaims()` verifies the JWT and refreshes it when it is about to expire.
 * This is an optimistic check only; pages, actions, and route handlers must
 * still authorize through `src/features/auth/session.ts`.
 */
export async function updateSupabaseSession(request: NextRequest): Promise<SessionUpdate> {
  const { url, publishableKey } = getSupabasePublicEnv();
  const persist = shouldPersistSession(request.cookies.get(REMEMBER_ME_COOKIE)?.value);
  const hadSessionCookie = request.cookies.getAll().some(({ name }) => AUTH_COOKIE_PATTERN.test(name));
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, publishableKey, {
    global: { fetch: fetchWithTimeout() },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, applySessionCookiePolicy(options, persist));
        }
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  // Do not run code between client creation and getClaims(): a refresh must
  // complete before the response is chosen.
  const { data, error } = await supabase.auth.getClaims();
  const claims = !error ? data?.claims : undefined;
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  const role = userId && claims
    ? resolveEffectiveRole({ email: typeof claims.email === "string" ? claims.email : null, app_metadata: claims.app_metadata }, process.env.DEVELOPER_EMAIL)
    : null;

  const confirmUser = async () => {
    const { data: user, error: userError } = await supabase.auth.getUser();
    if (!userError && user.user?.id === userId) return true;
    // Network trouble is not a revoked session: keep the cookies and trust the JWT.
    if (userError && !("status" in userError && typeof userError.status === "number" && userError.status >= 400 && userError.status < 500)) return true;
    await supabase.auth.signOut({ scope: "local" });
    return false;
  };

  // A getter: signing out in `confirmUser` replaces the response (cleared cookies).
  return { get response() { return response; }, userId, hadSessionCookie, unavailable: hadSessionCookie && isAuthRetryableFetchError(error), role, confirmUser };
}

/** Copies refreshed auth cookies and no-store headers onto a redirect or rewrite. */
export function withSessionCookies(target: NextResponse, source: NextResponse): NextResponse {
  for (const cookie of source.cookies.getAll()) target.cookies.set(cookie);
  for (const key of ["Cache-Control", "Expires", "Pragma"]) {
    const value = source.headers.get(key);
    if (value) target.headers.set(key, value);
  }
  return target;
}
