import "server-only";
import { purgeDueAccounts, type AccountPurgeClient } from "@/features/accounts/purge";
import { loadDeletionControls } from "@/features/controls/server";
import { drainTranslations } from "@/features/translation/queue";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { deleteDueFiles, FILE_KINDS, summarizeDueFiles, type FileKind, type RetentionClient } from "./files";

/**
 * The app's daily jobs. Vercel runs them every morning (`/api/cron/*`), and the Developer can run one at once from the
 * Settings page (2026-12-28). Each may run twice at the same time: files are written down before they are deleted,
 * accounts are erased one at a time under a lock, and texts are handed out to one run only.
 */
export type AppJob = "file_retention" | "account_erasure" | "translations";
export type JobOutcome = Readonly<{ ok: boolean; details: Record<string, unknown>; errors: readonly string[] }>;

/** Leave time to record the run before the platform's limit of 60 seconds; the rest continues on the next run. */
const WORK_BUDGET_MS = 45_000;
const TRANSLATION_BUDGET_MS = 35_000;
const short = (error: unknown) => (error instanceof Error ? error.message.slice(0, 200) : "unknown");

type Work = (startedAt: number, details: Record<string, unknown>, errors: string[]) => Promise<void>;

/**
 * Photo and voice files older than 90 days (see `files.ts`). Photos and voice have their own switches (the Developer's
 * Settings page, else IMAGE_RETENTION_ENABLED and VOICE_RETENTION_ENABLED); while one is off the run only counts.
 */
export async function runFileRetention(startedAt: number, details: Record<string, unknown>, errors: string[], preview = false): Promise<void> {
  const allowed = preview ? null : await loadDeletionControls();
  const on: Record<FileKind, boolean> = { photo: allowed?.photo_deletion === true, voice: allowed?.voice_deletion === true };
  for (const kind of FILE_KINDS) {
    try {
      const client = createSupabaseAdminClient() as unknown as RetentionClient;
      const summary = await summarizeDueFiles(client, kind);
      details[kind] = { deleting: on[kind], ...summary };
      if (!on[kind]) continue;
      const result = await deleteDueFiles(client, kind, { deadline: startedAt + WORK_BUDGET_MS });
      details[kind] = { deleting: true, ...summary, deleted: result.deleted, by_bucket: result.byBucket, complete: result.complete };
      errors.push(...result.errors);
    } catch (error) {
      errors.push(error instanceof Error ? short(error) : `${kind} unknown`);
    }
  }
}

/** The personal data of closed accounts whose 30 days have passed (user decision 2026-12-22); only counts them while its switch is off. */
const runAccountErasure: Work = async (startedAt, details, errors) => {
  try {
    const erasing = (await loadDeletionControls()).account_erasure;
    details.erasing = erasing;
    const client = createSupabaseAdminClient() as unknown as AccountPurgeClient;
    const due = await client.rpc("account_purge_due", { p_limit: 100 });
    if (due.error) throw new Error(`accounts due ${due.error.code ?? "unknown"}`);
    details.due = Array.isArray(due.data) ? due.data.length : 0;
    if (!erasing) return;
    // Errors name the account id and the step only, never personal data.
    const result = await purgeDueAccounts(client, { deadline: startedAt + WORK_BUDGET_MS, onError: (id, step) => errors.push(`${id}: ${step}`) });
    Object.assign(details, { erased: result.erased, failed: result.failed, complete: result.complete });
  } catch (error) {
    errors.push(short(error));
  }
};

/** Adds a share of the texts saved before translation existed, translates what is waiting (within the limits of `translation_settings`), and forgets texts that are in no record any more. */
const runTranslations: Work = async (_startedAt, details, errors) => {
  const step = async (name: string, work: () => Promise<unknown>) => {
    try { details[name] = await work(); } catch (error) { errors.push(`${name}: ${short(error)}`); }
  };
  const call = async (name: string) => {
    const { data, error } = await createSupabaseAdminClient().rpc(name);
    if (error) throw new Error(error.code);
    return data;
  };
  await step("added", () => call("translation_backfill"));
  await step("translated", () => drainTranslations(TRANSLATION_BUDGET_MS));
  await step("forgotten", () => call("translation_purge"));
};

const WORK: Readonly<Record<AppJob, Work>> = { file_retention: (...args) => runFileRetention(...args), account_erasure: runAccountErasure, translations: runTranslations };

/** Runs one job and records the run for the Developer's System health. Never rejects. */
export async function runJob(job: AppJob): Promise<JobOutcome> {
  const startedAt = new Date();
  const details: Record<string, unknown> = {};
  const errors: string[] = [];
  await WORK[job](startedAt.getTime(), details, errors).catch((error: unknown) => { errors.push(short(error)); });
  const failed = errors.length > 0;
  if (failed) console.error(JSON.stringify({ level: "error", source: `cron:${job}`, errors: errors.slice(0, 10) }));
  const logged = await createSupabaseAdminClient().rpc("record_app_job_run", {
    p_job: job, p_status: failed ? "failed" : "succeeded", p_started_at: startedAt.toISOString(),
    p_details: { ...details, duration_ms: Date.now() - startedAt.getTime() }, p_error: failed ? errors.join("; ") : null,
  }).then((result) => result.error?.code ?? null, () => "unreachable");
  if (logged) console.error(JSON.stringify({ level: "error", source: `cron:${job}`, message: "run not recorded", code: logged }));
  return { ok: !failed && !logged, details, errors };
}
