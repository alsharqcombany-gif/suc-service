import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Short-lived addresses of private files, by path. `gone`: files Storage says do not exist any more (photos and
 * recordings are deleted 90 days after upload, 2026-12-24), so the page can say so instead of showing nothing.
 * When signing fails as a whole both are empty: the files are only unreachable for now.
 */
export async function signFiles(client: SupabaseClient, bucket: string, paths: readonly (string | null | undefined)[], seconds: number): Promise<{ urls: Map<string, string>; gone: Set<string> }> {
  const urls = new Map<string, string>();
  const gone = new Set<string>();
  const known = [...new Set(paths.filter((path): path is string => Boolean(path)))];
  if (known.length > 0) {
    const { data } = await client.storage.from(bucket).createSignedUrls(known, seconds);
    for (const entry of data ?? []) {
      if (!entry.path) continue;
      if (entry.signedUrl) urls.set(entry.path, entry.signedUrl);
      else if (entry.error) gone.add(entry.path);
    }
  }
  return { urls, gone };
}
