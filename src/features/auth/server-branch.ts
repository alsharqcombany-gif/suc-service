import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The account's server-held branch (`app_metadata.branch_id`, which users cannot write), read
 * from Auth with the service role so a stale session cannot widen it. Null when the account
 * holds none. Used for strict branch isolation (user decision 2026-12-15).
 */
export async function serverBranchOf(client: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error) throw new Error(`server branch lookup failed (${error.code ?? error.status ?? "unknown"})`);
  const value = (data.user?.app_metadata as Record<string, unknown> | undefined)?.branch_id;
  return typeof value === "string" && UUID.test(value) ? value : null;
}
