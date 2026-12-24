/**
 * Deletes photo and voice files 90 days after their real upload (user decisions 2026-12-19, 2026-12-22, 2026-12-24;
 * migration 20261224220000_file_retention). Only the file goes: every record stays, and each deleted file stays
 * listed in `file_deletions`. Storage files can only be deleted through the Storage API, so this runs in the app,
 * daily, from GET /api/cron/file-retention, and only for the kinds whose own switch is on.
 *
 * Safe to run again at any point: the database writes the files down before they are deleted, returns unfinished
 * ones first, and counts a file as deleted only when Storage no longer has it.
 */

export const FILE_KINDS = ["photo", "voice"] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const FILE_RETENTION_BATCH = 500;

/** Each kind has its own switch; anything but "true" keeps every file. */
export const RETENTION_SWITCH: Readonly<Record<FileKind, string>> = { photo: "IMAGE_RETENTION_ENABLED", voice: "VOICE_RETENTION_ENABLED" };

export function deletionEnabled(kind: FileKind, env: Readonly<Record<string, string | undefined>>): boolean {
  return env[RETENTION_SWITCH[kind]] === "true";
}

type Failure = { code?: string; message?: string } | null;

/** The calls this job needs; satisfied by the Supabase admin client. */
export type RetentionClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: Failure }>;
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: Failure }> } };
};

/** `complete`: nothing due is left. `errors`: what failed; those files are tried again on the next run. */
export type FileDeletionResult = Readonly<{ deleted: number; byBucket: Record<string, number>; complete: boolean; errors: string[] }>;

/** Groups the chosen rows by bucket, keeping only well-formed entries. */
export function groupByBucket(rows: unknown): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  if (!Array.isArray(rows)) return groups;
  for (const row of rows as { bucket?: unknown; path?: unknown }[]) {
    if (typeof row?.bucket !== "string" || typeof row.path !== "string" || row.bucket === "" || row.path === "") continue;
    groups.set(row.bucket, [...(groups.get(row.bucket) ?? []), row.path]);
  }
  return groups;
}

/** Figures for the preview: how many files are due now and in a week, and when the next one is. Reads only. */
export async function summarizeDueFiles(client: RetentionClient, kind: FileKind): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc("file_retention_summary", { p_kind: kind });
  if (error || !data || typeof data !== "object") throw new Error(`${kind} summary failed (${error?.code ?? "unknown"})`);
  return data as Record<string, unknown>;
}

/** Deletes due files of one kind in batches, until none are left, the deadline passes, or something fails. */
export async function deleteDueFiles(client: RetentionClient, kind: FileKind, options: { deadline: number; now?: () => number; batch?: number }): Promise<FileDeletionResult> {
  const now = options.now ?? Date.now;
  const batch = options.batch ?? FILE_RETENTION_BATCH;
  const byBucket: Record<string, number> = {};
  const errors: string[] = [];
  let deleted = 0;
  while (now() < options.deadline) {
    const chosen = await client.rpc("file_retention_begin", { p_kind: kind, p_limit: batch });
    if (chosen.error) return { deleted, byBucket, complete: false, errors: [`choose ${kind} ${chosen.error.code ?? "unknown"}`] };
    const groups = groupByBucket(chosen.data);
    let count = 0;
    for (const [bucket, paths] of groups) {
      count += paths.length;
      const removed = await client.storage.from(bucket).remove(paths);
      if (removed.error) errors.push(`remove ${bucket}: ${(removed.error.message ?? "unknown").slice(0, 120)}`);
      // Also after an error: some of the files may be gone.
      const confirmed = await client.rpc("file_retention_done", { p_bucket: bucket, p_paths: paths });
      const gone = typeof confirmed.data === "number" ? confirmed.data : 0;
      if (confirmed.error) errors.push(`confirm ${bucket} ${confirmed.error.code ?? "unknown"}`);
      else if (!removed.error && gone < paths.length) errors.push(`${paths.length - gone} files still in ${bucket}`);
      byBucket[bucket] = (byBucket[bucket] ?? 0) + gone;
      deleted += gone;
    }
    // Never loop over files that would only come back.
    if (errors.length > 0) return { deleted, byBucket, complete: false, errors };
    if (count < batch) return { deleted, byBucket, complete: true, errors };
  }
  return { deleted, byBucket, complete: false, errors };
}
