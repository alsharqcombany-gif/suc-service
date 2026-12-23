import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { AccountState } from "./model";

/** The account's state; null when it is active. Callers authorize first. */
export async function loadAccountState(userId: string): Promise<AccountState | null> {
  const { data, error } = await createSupabaseAdminClient().from("account_status")
    .select("state,purge_after,reason").eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`account state failed (${error.code})`);
  const row = data as { state: AccountState["state"]; purge_after: string | null; reason: string | null } | null;
  return row ? { state: row.state, purgeAfter: row.purge_after, reason: row.reason } : null;
}

/**
 * What still ties the account to its work: branches and vehicles it supervises, open assigned tasks, a
 * trip or a task in progress, and its bank account balance (the database function deletion checks).
 */
export type AccountResponsibilities = Readonly<{ branches: number; vehicles: number; tasks: number; trips: number; work: number; balance: number }>;

export async function loadAccountResponsibilities(userId: string): Promise<AccountResponsibilities> {
  const { data, error } = await createSupabaseAdminClient().rpc("account_responsibilities", { p_user: userId });
  if (error) throw new Error(`account responsibilities failed (${error.code})`);
  const value = (data ?? {}) as Record<string, unknown>;
  const number = (key: string) => Number(value[key] ?? 0) || 0;
  return { branches: number("branches"), vehicles: number("vehicles"), tasks: number("tasks"), trips: number("trips"), work: number("work"), balance: number("balance") };
}

export function reportAccountError(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `accounts:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}
