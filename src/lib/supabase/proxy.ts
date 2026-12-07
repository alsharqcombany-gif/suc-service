import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { applySessionCookiePolicy, REMEMBER_ME_COOKIE, shouldPersistSession } from "./cookie-policy";
import { getSupabasePublicEnv } from "./env";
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
  /**
   * Role from the verified JWT's `app_metadata`. Used only to pick which page a
   * clean URL renders; pages re-authorize with `getUser()` on the server.
   */
  role: SystemRoleKey | null;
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

  return { response, userId, hadSessionCookie, role };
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
