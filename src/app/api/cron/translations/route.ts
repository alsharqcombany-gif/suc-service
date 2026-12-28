import { answerCron, refuseCron } from "@/features/retention/cron";

/** Daily: translates the texts that are still waiting (see `src/features/retention/jobs.ts`). */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  return refuseCron(request) ?? answerCron("translations");
}
