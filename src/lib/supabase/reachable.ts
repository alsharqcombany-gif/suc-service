import "server-only";
import { getSupabasePublicEnv } from "./env";

const KEPT_MS = 3_000;
const WAIT_MS = 3_000;
let kept: { until: number; answer: Promise<boolean> } | null = null;

async function answers(path: string): Promise<boolean> {
  const { url, publishableKey } = getSupabasePublicEnv();
  try {
    const response = await fetch(new URL(path, url), { method: "GET", headers: { apikey: publishableKey }, cache: "no-store", signal: AbortSignal.timeout(WAIT_MS) });
    // Refused is an answer too: only a service that is gone or failing is not.
    return response.status < 500;
  } catch {
    return false;
  }
}

/** Whether sign-in and the database answer this server. Asked at most once in three seconds, however many devices ask. */
export function serviceReachable(): Promise<boolean> {
  if (!kept || Date.now() >= kept.until) kept = { until: Date.now() + KEPT_MS, answer: Promise.all([answers("/auth/v1/health"), answers("/rest/v1/system_controls?select=key&limit=1")]).then((all) => all.every(Boolean)) };
  return kept.answer;
}
