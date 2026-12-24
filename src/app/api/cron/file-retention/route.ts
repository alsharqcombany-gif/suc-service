import { cronAnswer, finishCron, refuseCron } from "@/features/retention/cron";
import { deleteDueFiles, deletionEnabled, FILE_KINDS, summarizeDueFiles, type RetentionClient } from "@/features/retention/files";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Daily: photo and voice files older than 90 days (see `src/features/retention/files.ts`). Photos and voice have their
 * own switches (IMAGE_RETENTION_ENABLED, VOICE_RETENTION_ENABLED); while one is not "true" the run only counts what
 * would be deleted. `?preview=1` only counts, whatever the switches say, and is not recorded as a run.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Leave time to record the run before the platform's limit; the rest continues on the next run. */
const WORK_BUDGET_MS = 45_000;

export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;
  const preview = new URL(request.url).searchParams.has("preview");
  const startedAt = new Date();
  const details: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const kind of FILE_KINDS) {
    const enabled = !preview && deletionEnabled(kind, process.env);
    try {
      const client = createSupabaseAdminClient() as unknown as RetentionClient;
      const summary = await summarizeDueFiles(client, kind);
      details[kind] = { deleting: enabled, ...summary };
      if (!enabled) continue;
      const result = await deleteDueFiles(client, kind, { deadline: startedAt.getTime() + WORK_BUDGET_MS });
      details[kind] = { deleting: true, ...summary, deleted: result.deleted, by_bucket: result.byBucket, complete: result.complete };
      errors.push(...result.errors);
    } catch (error) {
      errors.push(error instanceof Error ? error.message.slice(0, 200) : `${kind} unknown`);
    }
  }
  if (preview) return cronAnswer({ preview: true, ...details, ...(errors.length ? { errors } : {}) }, errors.length ? 500 : 200);
  return finishCron("file_retention", startedAt, details, errors);
}
