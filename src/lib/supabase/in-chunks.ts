/**
 * Ids per `in` filter. The filter travels in the request URL; about 430 UUIDs
 * in one URL overflowed the HTTP header limit and failed the whole request
 * (QA 2026-12-15: the Vault page with a full history page).
 */
export const IN_CHUNK = 100;

type Result<T> = { data: T[] | null; error: { code?: string } | null };

/** Runs a lookup per chunk of ids and joins the rows; the first error is returned. */
export async function inChunks<T>(ids: readonly string[], run: (chunk: string[]) => PromiseLike<Result<T>>, size = IN_CHUNK): Promise<{ data: T[]; error: { code?: string } | null }> {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += size) chunks.push(ids.slice(start, start + size));
  const results = await Promise.all(chunks.map((chunk) => run(chunk)));
  const failed = results.find((result) => result.error);
  return { data: results.flatMap((result) => result.data ?? []), error: failed?.error ?? null };
}
