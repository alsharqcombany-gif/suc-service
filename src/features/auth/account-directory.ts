import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Slim account directory (migration 20261216110000_account_directory.sql, audit v5).
 *
 * Use this instead of `auth.admin.listUsers` to resolve names, roles and branches: listUsers sends
 * every account with its full Auth record (≈317 KB and up to 1.4 s for 283 accounts) and stopped at
 * 1,000 accounts. Rows keep the `app_metadata` / `user_metadata` shape, so the existing readers
 * (`accountLabel`, `resolveRoleFromAppMetadata`, `serverBranchId`, `resolveEffectiveRole`) apply as is.
 * Server-only: needs the service role.
 */
export type DirectoryAccount = Readonly<{
  id: string;
  email: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  banned_until: string | null;
}>;

export type DirectoryFilter = Readonly<{ ids?: readonly string[]; branchId?: string; roles?: readonly string[] }>;

/** PostgREST returns at most this many rows per call; larger directories are read page by page. */
const PAGE = 1000;
/** ids per call (keeps the request body small). */
const ID_CHUNK = 500;

export class AccountDirectoryError extends Error {
  constructor(readonly code: string | undefined) {
    super(`account directory failed (${code ?? "unknown"})`);
    this.name = "AccountDirectoryError";
  }
}

async function readAll(client: SupabaseClient, args: Record<string, unknown>): Promise<DirectoryAccount[]> {
  const rows: DirectoryAccount[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.rpc("account_directory", args).range(from, from + PAGE - 1);
    if (error) throw new AccountDirectoryError(error.code);
    const page = (data ?? []) as DirectoryAccount[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** Accounts matching every given filter (none: every account). An empty `ids` list matches nothing. */
export async function loadAccounts(client: SupabaseClient, filter: DirectoryFilter = {}): Promise<DirectoryAccount[]> {
  const base = { p_branch: filter.branchId ?? null, p_roles: filter.roles ? [...filter.roles] : null };
  if (!filter.ids) return readAll(client, { ...base, p_ids: null });
  const ids = [...new Set(filter.ids)];
  const out: DirectoryAccount[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) out.push(...(await readAll(client, { ...base, p_ids: ids.slice(i, i + ID_CHUNK) })));
  return out;
}
