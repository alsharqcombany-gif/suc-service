import "server-only";
import { recordDeveloperActivity } from "@/features/auth/developer-activity";
import { displayNames } from "@/features/tracking/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { accountIds, isTableName, TABLE_PAGE_SIZE, type TablePage, type TableSummary } from "./tables";

/** Every table with its size; null when it could not be read. Callers verify the Developer account. */
export async function loadTables(): Promise<TableSummary[] | null> {
  const { data, error } = await createSupabaseAdminClient().rpc("developer_tables");
  if (error) return failed("list", error);
  return (data as { name: string; row_count: number; exact: boolean; size_bytes: number }[])
    .map((row) => ({ name: row.name, rows: Number(row.row_count), exact: row.exact, bytes: Number(row.size_bytes) }));
}

export type LoadedPage = Readonly<{ page: TablePage; /** Names of the accounts in these rows, by id. */ people: ReadonlyMap<string, string> }>;
type Question = Readonly<{ search?: string; sort?: string; descending?: boolean; page?: number; match?: Readonly<Record<string, string>> }>;

/** A page of one table, or (`match`) the one record with this key, whole. "missing": no such table; null: could not be read. */
export async function loadTablePage(developer: { id: string }, table: string, { search, sort, descending = true, page = 1, match }: Question): Promise<LoadedPage | "missing" | null> {
  if (!isTableName(table)) return "missing";
  const client = createSupabaseAdminClient();
  const { data, error } = await client.rpc("developer_table_page", {
    p_table: table, p_search: search || null, p_sort: sort || null, p_descending: descending,
    p_limit: match ? 1 : TABLE_PAGE_SIZE, p_offset: (page - 1) * TABLE_PAGE_SIZE, p_match: match ?? null, p_full: Boolean(match),
  });
  if (error) return failed(table, error);
  if (!data) return "missing";
  // Which table was opened is kept in the activity log, never what was in it or searched for.
  await recordDeveloperActivity(developer.id, { kind: "table", table });
  const found = data as TablePage;
  const people = await displayNames(client, accountIds(found)).catch(() => new Map<string, { name: string }>());
  return { page: found, people: new Map([...people].map(([id, person]) => [id, person.name])) };
}

function failed(table: string, error: { code?: string }): null {
  console.error(JSON.stringify({ level: "error", source: "developer:tables", table, code: error.code ?? "unknown" }));
  return null;
}
