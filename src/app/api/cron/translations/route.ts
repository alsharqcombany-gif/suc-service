import { finishCron, refuseCron } from "@/features/retention/cron";
import { drainTranslations } from "@/features/translation/queue";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Daily: adds a share of the texts saved before this system existed, translates what is still waiting (within the
 * limits of `translation_settings`), and forgets texts that are in no record any more.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;
  const startedAt = new Date();
  const details: Record<string, unknown> = {};
  const errors: string[] = [];
  const step = async (name: string, work: () => Promise<unknown>) => {
    try { details[name] = await work(); } catch (error) { errors.push(`${name}: ${error instanceof Error ? error.message.slice(0, 160) : "unknown"}`); }
  };
  const call = async (name: string) => {
    const { data, error } = await createSupabaseAdminClient().rpc(name);
    if (error) throw new Error(error.code);
    return data;
  };
  await step("added", () => call("translation_backfill"));
  await step("translated", () => drainTranslations(35_000));
  await step("forgotten", () => call("translation_purge"));
  return finishCron("translations", startedAt, details, errors);
}
