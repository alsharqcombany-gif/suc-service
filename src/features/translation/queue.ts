import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { loadControls } from "@/features/controls/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { translateTexts, translationConfigured } from "./google";
import { groupJobs, type Job } from "./model";

/**
 * The background work: takes texts from the queue (`translations` rows still pending), asks Google, saves the answers.
 * It runs after a response was sent (`scheduleTranslation`) and in the daily job, never while somebody waits for a save.
 * The database hands out the work, books the characters and applies the limits, so parallel runs never repeat a text
 * or pass a limit together.
 */

const BUDGET_MS = 25_000;

export function reportTranslationError(source: string, error: unknown) {
  // Never the text itself. A warning, not an error: the page is complete, only in the original language.
  console.warn(JSON.stringify({ level: "warn", source: `translation:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200) }));
}

export type DrainResult = Readonly<{ translated: number; requests: number; failures: readonly string[] }>;

export async function drainTranslations(budgetMs = BUDGET_MS): Promise<DrainResult> {
  const failures: string[] = [];
  let translated = 0;
  let requests = 0;
  if (!translationConfigured()) return { translated, requests, failures: ["not_configured"] };
  // Switched off by the Developer: the texts wait in the queue and are translated once it is on again.
  if (!(await loadControls()).translation) return { translated, requests, failures: [] };
  const client = createSupabaseAdminClient();
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    // One target language per claim keeps a failure's effect to its own request.
    const lease = randomUUID();
    const claimed = await client.rpc("translation_claim", { p_lease: lease });
    if (claimed.error) throw new Error(`claim failed (${claimed.error.code})`);
    const jobs = (claimed.data ?? []) as Job[];
    if (jobs.length === 0) break;
    const outcomes = await Promise.all(groupJobs(jobs).map(async (group) => {
      requests += 1;
      return { group, answer: await translateTexts(group.map((job) => job.source), group[0].locale, group[0].source_locale) };
    }));
    const done = outcomes.flatMap(({ group, answer }) => (answer.ok ? group.map((job, index) => ({ id: job.text_id, locale: job.locale, text: answer.items[index].text, detected: answer.items[index].detected })) : []));
    if (done.length > 0) {
      const saved = await client.rpc("translation_finish", { p_lease: lease, p_items: done });
      if (saved.error) throw new Error(`finish failed (${saved.error.code})`);
      translated += Number(saved.data ?? 0);
    }
    const failed = outcomes.flatMap(({ answer }) => (answer.ok ? [] : [answer.failure]));
    // An empty answer for a text also gives it back.
    const empty = done.some((item) => item.text.trim() === "");
    if (failed.length === 0 && !empty) continue;
    const pause = Math.max(0, ...failed.map((failure) => failure.pauseSeconds));
    const code = failed[0]?.code ?? "empty_answer";
    failures.push(code);
    const given = await client.rpc("translation_fail", {
      p_lease: lease, p_error: code, p_permanent: failed.length > 0 && failed.every((failure) => failure.permanent), p_refund: failed.length > 0, p_pause_seconds: pause,
    });
    if (given.error) throw new Error(`fail failed (${given.error.code})`);
    if (pause > 0) break;
  }
  return { translated, requests, failures };
}

/** When a run was last asked for in this process and has not started: one run serves every request meanwhile. */
let scheduledAt = 0;
/** A run that never started (the platform stopped the process) blocks nothing after this. */
const SCHEDULE_LOST_MS = 30_000;

/** Translates what is waiting once the current response has been sent. Never throws and never delays the caller. */
export function scheduleTranslation() {
  if (Date.now() - scheduledAt < SCHEDULE_LOST_MS || !translationConfigured()) return;
  try {
    after(async () => {
      scheduledAt = 0;
      await drainTranslations().catch((error: unknown) => reportTranslationError("drain", error));
    });
    scheduledAt = Date.now();
  } catch {
    // Outside a request (a script, a build): the next request or the daily job does it.
  }
}
