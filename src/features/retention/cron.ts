import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** Shared by the app's daily jobs (vercel.json `crons`). Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. */

const noStore = { "Cache-Control": "private, no-store" };
const digest = (value: string) => createHash("sha256").update(value).digest();

export const cronAnswer = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: noStore });

/** The refusal for a caller without the secret; null when the job may run. No secret set: every job is off. */
export function refuseCron(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return cronAnswer({ error: "disabled" }, 503);
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) return cronAnswer({ error: "forbidden" }, 401);
  return null;
}

/** Records the run for the Developer's System health and answers with its figures; a failure answers 500, so Vercel's log shows it too. */
export async function finishCron(job: "file_retention" | "account_erasure" | "translations", startedAt: Date, details: Record<string, unknown>, errors: readonly string[]): Promise<NextResponse> {
  const failed = errors.length > 0;
  if (failed) console.error(JSON.stringify({ level: "error", source: `cron:${job}`, errors: errors.slice(0, 10) }));
  const logged = await createSupabaseAdminClient().rpc("record_app_job_run", {
    p_job: job, p_status: failed ? "failed" : "succeeded", p_started_at: startedAt.toISOString(),
    p_details: { ...details, duration_ms: Date.now() - startedAt.getTime() }, p_error: failed ? errors.join("; ") : null,
  }).then((result) => result.error?.code ?? null, () => "unreachable");
  if (logged) console.error(JSON.stringify({ level: "error", source: `cron:${job}`, message: "run not recorded", code: logged }));
  return cronAnswer({ ok: !failed && !logged, ...details, ...(failed ? { errors } : {}) }, failed || logged ? 500 : 200);
}
