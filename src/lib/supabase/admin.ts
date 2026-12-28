import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv, isPrivilegedSupabaseKey, SupabaseConfigError } from "./env";
import { noticeContentWrites } from "./content-writes";
import { fetchWithTimeout } from "./timeout";

/**
 * Privileged Supabase client (secret / service-role key). Server-only: the
 * `server-only` import fails the build if a Client Component imports this file,
 * and SUPABASE_SECRET_KEY has no NEXT_PUBLIC_ prefix, so Next.js never inlines it.
 *
 * It bypasses RLS, so use it only inside narrowly scoped server code
 * (account requests, Admin provisioning), never for normal data access.
 */
export function createSupabaseAdminClient() {
  const { url, secretKey } = adminEnv();
  return createClient(url, secretKey, {
    global: { fetch: noticeContentWrites(fetchWithTimeout()) },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * The project's own metrics page (processor, memory and disk of the database server), as Prometheus text. Null when it
 * cannot be read. Only for the Developer health check; a local Supabase has no such page.
 */
export async function readProjectMetrics(timeoutMs = 5_000): Promise<string | null> {
  try {
    const { url, secretKey } = adminEnv();
    const response = await fetch(new URL("/customer/v1/privileged/metrics", url), {
      headers: { authorization: `Basic ${Buffer.from(`service_role:${secretKey}`).toString("base64")}` },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

function adminEnv() {
  const { url } = getSupabasePublicEnv();
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!secretKey) {
    throw new SupabaseConfigError(
      "Missing SUPABASE_SECRET_KEY. Add the secret key (Project Settings → API Keys → Secret keys) to .env.local. It is server-only; never prefix it with NEXT_PUBLIC_.",
    );
  }
  if (!isPrivilegedSupabaseKey(secretKey)) {
    throw new SupabaseConfigError("SUPABASE_SECRET_KEY must be a secret (sb_secret_…) or legacy service_role key.");
  }
  return { url, secretKey };
}
