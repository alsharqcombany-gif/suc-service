/**
 * Reads every row of a query page by page. PostgREST returns at most 1000 rows
 * per request whatever `.limit()` asks for, so a single `.limit(5000)` read is
 * silently cut at 1000. `page(from, to)` must build the query with a stable
 * order (end on a unique column) and apply `.range(from, to)`.
 */
export const READ_PAGE = 1000;

type PageResult<T> = { data: T[] | null; error: { code?: string; message?: string } | null };

export async function readAll<T>(page: (from: number, to: number) => PromiseLike<PageResult<T>>, options: { max?: number } = {}): Promise<{ data: T[]; error: PageResult<T>["error"] }> {
  const max = options.max ?? 100_000;
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + READ_PAGE - 1);
    if (error) return { data: rows, error };
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < READ_PAGE || rows.length >= max) return { data: rows, error: null };
  }
}
