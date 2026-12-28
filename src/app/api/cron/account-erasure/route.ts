import { answerCron, refuseCron } from "@/features/retention/cron";

/** Daily: erases the personal data of closed accounts whose 30 days have passed (see `src/features/retention/jobs.ts`). */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  return refuseCron(request) ?? answerCron("account_erasure");
}
