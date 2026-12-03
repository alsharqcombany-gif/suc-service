/**
 * Public Supabase configuration shared by browser and server clients.
 *
 * Only the project URL and the publishable (or legacy anon) key belong here:
 * both are designed to be public and are protected by Row Level Security.
 * A secret / service-role key must never be placed in a NEXT_PUBLIC_ variable,
 * so this module refuses to start when it detects one.
 */

export type SupabasePublicEnv = Readonly<{ url: string; publishableKey: string }>;

export class SupabaseConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupabaseConfigError";
  }
}

/** Returns true when a key is privileged and must never reach the browser. */
export function isPrivilegedSupabaseKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;

  // Legacy keys are JWTs; the service-role key carries `"role":"service_role"`.
  const parts = key.split(".");
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(base64UrlDecode(parts[1])) as { role?: unknown };
    return payload.role === "service_role";
  } catch {
    return false;
  }
}

export function validateSupabasePublicEnv(url: string | undefined, publishableKey: string | undefined): SupabasePublicEnv {
  const missing = [
    !url && "NEXT_PUBLIC_SUPABASE_URL",
    !publishableKey && "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  ].filter(Boolean);
  if (missing.length > 0 || !url || !publishableKey) {
    throw new SupabaseConfigError(
      `Missing Supabase environment variable(s): ${missing.join(", ")}. Copy .env.example to .env.local and fill in the values from the Supabase dashboard (Project Settings → API Keys).`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_URL is not a valid URL.");
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    throw new SupabaseConfigError("NEXT_PUBLIC_SUPABASE_URL must use https outside local development.");
  }

  if (isPrivilegedSupabaseKey(publishableKey)) {
    throw new SupabaseConfigError(
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY contains a secret or service-role key. Use the publishable (or legacy anon) key; privileged keys must never be exposed to the browser.",
    );
  }

  return { url: url.replace(/\/+$/, ""), publishableKey };
}

/**
 * NEXT_PUBLIC_ variables are inlined at build time only when referenced
 * literally, so they are read here by name rather than dynamically.
 */
export function getSupabasePublicEnv(): SupabasePublicEnv {
  return validateSupabasePublicEnv(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
}

function base64UrlDecode(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return atob(base64);
}
