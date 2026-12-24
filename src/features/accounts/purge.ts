/**
 * Erases the personal data of accounts whose 30 days have passed (user decision 2026-12-22, migration
 * 20261223120000_account_lifecycle). The database lists the due accounts, checks each one again and
 * erases it in one transaction; the profile picture is a Storage file, which only the Storage API can
 * delete, so this runs in the app, daily, from GET /api/cron/account-erasure.
 *
 * The picture goes first: an erased account is never listed again, so a picture left behind would stay.
 * Idempotent; an account that fails is tried again on the next run and never holds up the others.
 */

export const ACCOUNT_PURGE_BATCH = 20;
const PICTURES = "profile-pictures";

type Failure = { code?: string; message?: string } | null;

/** The calls this job needs; satisfied by the Supabase admin client. */
export type AccountPurgeClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: Failure }>;
  storage: {
    from(bucket: string): {
      list(folder: string): PromiseLike<{ data: { name: string }[] | null; error: Failure }>;
      remove(paths: string[]): PromiseLike<{ error: Failure }>;
    };
  };
};

export type AccountPurgeResult = Readonly<{ erased: number; failed: number; complete: boolean }>;

/** Throws only when the due accounts cannot be listed. `onError` gets the account id and the step, never personal data. */
export async function purgeDueAccounts(
  client: AccountPurgeClient,
  options: { deadline: number; now?: () => number; onError?: (accountId: string, step: string) => void },
): Promise<AccountPurgeResult> {
  const now = options.now ?? Date.now;
  const due = await client.rpc("account_purge_due", { p_limit: ACCOUNT_PURGE_BATCH });
  if (due.error) throw new Error(`accounts due for erasing failed (${due.error.code ?? "unknown"})`);
  const ids = Array.isArray(due.data) ? due.data.filter((id): id is string => typeof id === "string" && id !== "") : [];

  let erased = 0;
  let failed = 0;
  for (const id of ids) {
    if (now() >= options.deadline) return { erased, failed, complete: false };
    try {
      await removePictures(client, id);
      const purged = await client.rpc("account_purge", { p_user: id });
      if (purged.error) throw new Error(`erase ${purged.error.code ?? "unknown"}`);
      // false: restored in the meantime.
      if (purged.data === true) erased += 1;
    } catch (error) {
      failed += 1;
      options.onError?.(id, error instanceof Error ? error.message.slice(0, 120) : "unknown");
    }
  }
  return { erased, failed, complete: failed === 0 && ids.length < ACCOUNT_PURGE_BATCH };
}

/** Every file in the account's folder, so a replaced picture that was never cleaned up goes too. */
async function removePictures(client: AccountPurgeClient, accountId: string): Promise<void> {
  const bucket = client.storage.from(PICTURES);
  const files = await bucket.list(accountId);
  if (files.error) throw new Error("picture list");
  const paths = (files.data ?? []).map((file) => `${accountId}/${file.name}`);
  if (paths.length === 0) return;
  const removed = await bucket.remove(paths);
  if (removed.error) throw new Error("picture remove");
}
