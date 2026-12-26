import { formatPhone } from "../../lib/phone";

/**
 * An account's display name, as other people see it.
 *
 * Read from server-held `app_metadata.full_name` (only the server can write it): `user_metadata` is
 * writable by its owner straight through the Supabase Auth API with the public key, which would let any
 * user rename themselves (for example as an Admin) everywhere colleagues see them (audit v4, 2026-12-16).
 * Accounts created before the name was mirrored fall back to `user_metadata.full_name` only while
 * `app_metadata` has no `full_name` key at all; migration `20261216090000_server_held_display_name.sql`
 * mirrors every existing name, and account creation writes both.
 */
type MetadataHolder = Readonly<{ app_metadata?: unknown; user_metadata?: unknown }>;

function field(metadata: unknown, key: string): unknown {
  return metadata && typeof metadata === "object" ? (metadata as Record<string, unknown>)[key] : undefined;
}

/** The trimmed display name, or null when the account has none. */
export function accountDisplayName(user: MetadataHolder): string | null {
  const held = field(user.app_metadata, "full_name");
  const value = held !== undefined ? held : field(user.user_metadata, "full_name");
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The display name, else the username, else the fallback (for lists that always show something). */
export function accountLabel(user: MetadataHolder, fallback = "—"): string {
  const username = field(user.app_metadata, "username");
  return accountDisplayName(user) ?? (typeof username === "string" && username ? username : fallback);
}

/** The phone colleagues may call: from the profile, else the contact phone, else the sign-in phone. An empty value never hides the next one. */
export function accountPhone(user: MetadataHolder & Readonly<{ phone?: string | null }>): string | null {
  const values = [field(field(user.user_metadata, "profile"), "phone"), field(user.app_metadata, "contact_phone"), user.phone];
  for (const value of values) if (typeof value === "string" && value.trim()) return formatPhone(value);
  return null;
}
