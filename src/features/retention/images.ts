/**
 * Uploaded image retention (user decision 2026-12-19): every image file staff
 * uploaded is deleted from Storage 90 days after upload
 * (`retention_settings.uploaded_images`). Records stay; only the file goes.
 * The database lists expired files and records deletions
 * (supabase/migrations/20261219220000_image_retention.sql); Storage files can
 * only be deleted through the Storage API, so this runs in the app, daily,
 * from GET /api/cron/image-retention.
 *
 * Idempotent: a file deleted but not yet recorded is simply deleted again
 * (Storage ignores missing files) and recorded on the next pass.
 */

export const IMAGE_RETENTION_BATCH = 500;

/** The calls this job needs; satisfied by the Supabase admin client. */
export type RetentionClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
  storage: { from(bucket: string): { remove(paths: string[]): PromiseLike<{ error: { message?: string } | null }> } };
};

export type ImageRetentionResult = Readonly<{ deleted: number; batches: number; byBucket: Record<string, number>; complete: boolean }>;

export class ImageRetentionError extends Error {
  constructor(step: string, detail: string | undefined) {
    super(`image retention ${step} failed (${detail ?? "unknown"})`);
    this.name = "ImageRetentionError";
  }
}

/** Groups candidate rows by bucket, keeping only well-formed entries. */
export function groupByBucket(rows: unknown): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  if (!Array.isArray(rows)) return groups;
  for (const row of rows as { bucket?: unknown; path?: unknown }[]) {
    if (typeof row?.bucket !== "string" || typeof row.path !== "string" || row.path === "") continue;
    const list = groups.get(row.bucket) ?? [];
    list.push(row.path);
    groups.set(row.bucket, list);
  }
  return groups;
}

/**
 * Deletes expired image files in batches until none are left or the deadline
 * passes (the rest continue on the next run). Throws on the first failure, so a
 * file is recorded as deleted only after Storage confirmed the delete.
 */
export async function purgeExpiredImages(client: RetentionClient, options: { deadline: number; now?: () => number; batch?: number }): Promise<ImageRetentionResult> {
  const now = options.now ?? Date.now;
  const batch = options.batch ?? IMAGE_RETENTION_BATCH;
  const byBucket: Record<string, number> = {};
  let deleted = 0;
  let batches = 0;
  while (now() < options.deadline) {
    const candidates = await client.rpc("image_retention_candidates", { p_limit: batch });
    if (candidates.error) throw new ImageRetentionError("candidates", candidates.error.code);
    const groups = groupByBucket(candidates.data);
    if (groups.size === 0) return { deleted, batches, byBucket, complete: true };
    batches += 1;
    let count = 0;
    let recorded = 0;
    for (const [bucket, paths] of groups) {
      const removed = await client.storage.from(bucket).remove(paths);
      if (removed.error) throw new ImageRetentionError(`remove ${bucket}`, removed.error.message?.slice(0, 120));
      const marked = await client.rpc("mark_images_purged", { p_bucket: bucket, p_paths: paths });
      if (marked.error) throw new ImageRetentionError(`mark ${bucket}`, marked.error.code);
      recorded += typeof marked.data === "number" ? marked.data : 0;
      byBucket[bucket] = (byBucket[bucket] ?? 0) + paths.length;
      count += paths.length;
    }
    deleted += count;
    if (count < batch) return { deleted, batches, byBucket, complete: true };
    // Nothing recorded: the same files would come back; stop instead of looping until the deadline.
    if (recorded === 0) throw new ImageRetentionError("mark", "no deletions recorded");
  }
  return { deleted, batches, byBucket, complete: false };
}
