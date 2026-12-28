import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runJob, type AppJob } from "./jobs";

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

/** Runs the job, records the run and answers with its figures; a failure answers 500, so Vercel's log shows it too. */
export async function answerCron(job: AppJob): Promise<NextResponse> {
  const { ok, details, errors } = await runJob(job);
  return cronAnswer({ ok, ...details, ...(errors.length > 0 ? { errors } : {}) }, ok ? 200 : 500);
}
