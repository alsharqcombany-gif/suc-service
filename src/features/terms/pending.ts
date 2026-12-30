import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** An account that owes nothing is not asked about again for this long, so a new version reaches everyone within it. */
const KEPT_MS = 30_000;
const WAIT_MS = 5_000;
const MAX_KEPT = 5_000;

/** When each account was last known to owe nothing. One that does owe is asked about every time. */
const clear = new Map<string, number>();
const asking = new Map<string, Promise<string | null>>();

/** Whether the account agreed could not be read, and it is not known from before: it is not let in on a guess. */
export class TermsUnavailableError extends Error {
  constructor() {
    super("The agreement to the terms could not be checked");
    this.name = "TermsUnavailableError";
  }
}

async function ask(userId: string): Promise<string | null> {
  let code: string | undefined;
  try {
    const { data, error } = await createSupabaseAdminClient().rpc("terms_pending", { p_user: userId }).abortSignal(AbortSignal.timeout(WAIT_MS));
    if (!error) {
      if (typeof data === "string") { clear.delete(userId); return data; }
      if (clear.size >= MAX_KEPT) clear.clear();
      clear.set(userId, Date.now());
      return null;
    }
    // Before the migration there is nothing to agree to.
    if (error.code === "PGRST202" || error.code === "42883") return null;
    code = error.code;
  } catch (error) {
    code = error instanceof Error ? error.name : undefined;
  }
  console.warn(JSON.stringify({ level: "warn", source: "terms:pending", code: code ?? "unknown" }));
  if (clear.has(userId)) return null;
  throw new TermsUnavailableError();
}

/** The version of the terms this account must still agree to; null: none. Throws `TermsUnavailableError`. */
export function pendingTerms(userId: string, fresh = false): Promise<string | null> {
  if (!fresh && Date.now() - (clear.get(userId) ?? -Infinity) < KEPT_MS) return Promise.resolve(null);
  const known = asking.get(userId);
  if (known && !fresh) return known;
  const answer = ask(userId).finally(() => { if (asking.get(userId) === answer) asking.delete(userId); });
  asking.set(userId, answer);
  return answer;
}

/** It has just agreed. */
export function forgetPending(userId: string): void {
  asking.delete(userId);
  clear.set(userId, Date.now());
}
