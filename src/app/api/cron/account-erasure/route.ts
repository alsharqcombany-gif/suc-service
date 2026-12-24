import { purgeDueAccounts, type AccountPurgeClient } from "@/features/accounts/purge";
import { finishCron, refuseCron } from "@/features/retention/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Daily: erases the personal data of closed accounts whose 30 days have passed (user decision 2026-12-22). Its own job
 * and its own switch (ACCOUNT_ERASURE_ENABLED); while that is not "true" the run only counts the accounts that are due.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const WORK_BUDGET_MS = 45_000;

export async function GET(request: Request) {
  const refused = refuseCron(request);
  if (refused) return refused;
  const startedAt = new Date();
  const errors: string[] = [];
  const enabled = process.env.ACCOUNT_ERASURE_ENABLED === "true";
  let details: Record<string, unknown> = { erasing: enabled };
  try {
    const client = createSupabaseAdminClient() as unknown as AccountPurgeClient;
    const due = await client.rpc("account_purge_due", { p_limit: 100 });
    if (due.error) throw new Error(`accounts due ${due.error.code ?? "unknown"}`);
    details = { ...details, due: Array.isArray(due.data) ? due.data.length : 0 };
    if (enabled) {
      // Errors name the account id and the step only, never personal data.
      const result = await purgeDueAccounts(client, { deadline: startedAt.getTime() + WORK_BUDGET_MS, onError: (id, step) => errors.push(`${id}: ${step}`) });
      details = { ...details, erased: result.erased, failed: result.failed, complete: result.complete };
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
  return finishCron("account_erasure", startedAt, details, errors);
}
