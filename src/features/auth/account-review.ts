import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { toPendingAccount, type PendingAccount } from "./accounts";
import { authorize } from "./session";

export type PendingAccountsResult = { ok: true; accounts: PendingAccount[] } | { ok: false; reason: "forbidden" | "unavailable" };

/** Pending account requests, oldest first. Admin only (checked here, not just by the page). */
export async function listPendingAccounts(): Promise<PendingAccountsResult> {
  const auth = await authorize("accounts:review");
  if (!auth.ok) return { ok: false, reason: "forbidden" };

  try {
    const admin = createSupabaseAdminClient();
    const accounts: PendingAccount[] = [];
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) return { ok: false, reason: "unavailable" };
      for (const user of data.users) {
        const pending = toPendingAccount(user);
        if (pending) accounts.push(pending);
      }
      if (data.users.length < 1000) break;
    }
    return { ok: true, accounts: accounts.sort((a, b) => (a.requestedAt ?? "").localeCompare(b.requestedAt ?? "")) };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
