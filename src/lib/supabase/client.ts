"use client";

import { createBrowserClient, parseCookieHeader, serializeCookieHeader } from "@supabase/ssr";
import { applySessionCookiePolicy, REMEMBER_ME_COOKIE, shouldPersistSession } from "./cookie-policy";
import { getSupabasePublicEnv } from "./env";

/**
 * Supabase client for Client Components. It uses only the public URL and
 * publishable key, refreshes tokens in the background, and writes the same
 * auth cookies as the server, honoring the "Remember me" policy.
 * Never use it to make authorization decisions; the server decides.
 */
export function createSupabaseBrowserClient() {
  const { url, publishableKey } = getSupabasePublicEnv();

  return createBrowserClient(url, publishableKey, {
    cookies: {
      getAll() {
        return parseCookieHeader(document.cookie).map(({ name, value }) => ({ name, value: value ?? "" }));
      },
      setAll(cookiesToSet) {
        const remember = parseCookieHeader(document.cookie).find(({ name }) => name === REMEMBER_ME_COOKIE)?.value;
        const persist = shouldPersistSession(remember);
        for (const { name, value, options } of cookiesToSet) {
          document.cookie = serializeCookieHeader(name, value, applySessionCookiePolicy(options, persist));
        }
      },
    },
  });
}
