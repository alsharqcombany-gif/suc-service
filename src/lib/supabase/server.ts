import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { applySessionCookiePolicy, REMEMBER_ME_COOKIE, shouldPersistSession } from "./cookie-policy";
import { getSupabasePublicEnv } from "./env";
import { noticeContentWrites } from "./content-writes";
import { fetchWithTimeout } from "./timeout";

/**
 * Supabase client for Server Components, Server Actions, and Route Handlers.
 * Create one per request. It acts as the signed-in user (publishable key +
 * session cookie), so future RLS policies apply. No service-role key is used.
 * `persistSession` overrides the stored "Remember me" choice (used at sign-in).
 */
export async function createSupabaseServerClient(config?: { persistSession?: boolean }) {
  // Read cookies first: it marks the route as dynamic, so configuration is
  // validated per request rather than during static prerendering.
  const cookieStore = await cookies();
  const { url, publishableKey } = getSupabasePublicEnv();

  return createServerClient(url, publishableKey, {
    global: { fetch: noticeContentWrites(fetchWithTimeout()) },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        const persist = config?.persistSession ?? shouldPersistSession(cookieStore.get(REMEMBER_ME_COOKIE)?.value);
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, applySessionCookiePolicy(options, persist));
          }
        } catch {
          // Server Components cannot write cookies. The proxy refreshes the
          // session on every request, so this write is safe to skip there.
        }
      },
    },
  });
}
