import { answerCron, cronAnswer, refuseCron } from "@/features/retention/cron";
import { runFileRetention } from "@/features/retention/jobs";

/**
 * Daily: photo and voice files older than 90 days (see `src/features/retention/jobs.ts`).
 * `?preview=1` only counts, whatever the switches say, and is not recorded as a run.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;
  if (!new URL(request.url).searchParams.has("preview")) return answerCron("file_retention");
  const details: Record<string, unknown> = {};
  const errors: string[] = [];
  await runFileRetention(Date.now(), details, errors, true);
  return cronAnswer({ preview: true, ...details, ...(errors.length ? { errors } : {}) }, errors.length ? 500 : 200);
}
