import type { PlanName, PlanSource } from "./health";

/**
 * The project's real Supabase plan, asked of Supabase itself (user request 2026-12-28: the Developer page showed Free
 * limits on a Pro project, because the plan was only a setting of ours). Two reads of the Management API: the project
 * names its organization, and the organization has the plan. No environment, cache or logging here; server.ts has them.
 */
const MANAGEMENT_API = "https://api.supabase.com/v1";
/** For both reads together: the Developer page waits for this. */
const TIMEOUT_MS = 4_000;

/** Plans whose included space we know. Enterprise is agreed per customer, so it counts as not read. */
const KNOWN: readonly PlanName[] = ["free", "pro", "team"];

export type PlanAnswer = Readonly<{ plan: PlanName; source: "supabase" }> | Readonly<{ plan: null; source: Exclude<PlanSource, "supabase"> }>;

/** The project ref in `https://<ref>.supabase.co`; null for any other address (a local or custom one). */
export function projectRef(url: string | undefined): string | null {
  return /^https:\/\/([a-z]{20})\.supabase\.co\/?$/.exec(url?.trim() ?? "")?.[1] ?? null;
}

export async function readSupabasePlan(input: { url: string | undefined; token: string | undefined }, request: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<PlanAnswer> {
  const token = input.token?.trim();
  const ref = projectRef(input.url);
  if (!token || !ref) return { plan: null, source: "notConnected" };
  const signal = AbortSignal.timeout(timeoutMs);
  const read = async (path: string) => {
    const response = await request(`${MANAGEMENT_API}${path}`, { headers: { authorization: `Bearer ${token}` }, signal, cache: "no-store", redirect: "error" });
    // 404 too: Supabase may hide what a token is not allowed to see.
    if ([401, 403, 404].includes(response.status)) return "refused" as const;
    return response.ok ? ((await response.json()) as Record<string, unknown>) : null;
  };
  try {
    const project = await read(`/projects/${ref}`);
    if (project === "refused") return { plan: null, source: "refused" };
    const slug = project?.organization_slug;
    if (typeof slug !== "string" || !/^[\w-]+$/.test(slug)) return { plan: null, source: "unreadable" };
    const organization = await read(`/organizations/${slug}`);
    if (organization === "refused") return { plan: null, source: "refused" };
    const plan = KNOWN.find((name) => name === organization?.plan);
    return plan ? { plan, source: "supabase" } : { plan: null, source: "unreadable" };
  } catch {
    return { plan: null, source: "unreadable" };
  }
}
