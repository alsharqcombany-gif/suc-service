/**
 * Session persistence policy for Supabase auth cookies.
 *
 * Supabase writes its auth cookies with a long max-age. When the user signs in
 * without "Remember me", this policy removes max-age/expires so the auth cookies
 * become browser-session cookies. The same policy is applied wherever Supabase
 * writes cookies (proxy, server, browser) so a token refresh cannot silently
 * turn a session cookie back into a persistent one.
 */

/** Non-sensitive preference cookie; readable by the browser client on purpose. */
export const REMEMBER_ME_COOKIE = "suc-remember-me";

type CookieLifetime = { maxAge?: number; expires?: Date | number | string };

export function shouldPersistSession(rememberCookieValue: string | undefined): boolean {
  return rememberCookieValue !== "0";
}

export function applySessionCookiePolicy<T extends CookieLifetime>(options: T, persist: boolean): T {
  // Deletions (max-age 0) must keep their max-age so the cookie is removed.
  if (persist || options.maxAge === 0) return options;
  const sessionOnly = { ...options };
  delete sessionOnly.maxAge;
  delete sessionOnly.expires;
  return sessionOnly;
}
