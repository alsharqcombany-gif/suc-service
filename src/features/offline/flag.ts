import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { SystemRoleKey } from "@/lib/roles";
import type { OfflineSetup } from "@/components/offline/offline-provider";
import type { CurrentUser } from "@/features/auth/session";
import { loadControls } from "@/features/controls/server";
import { isDraining, offlineRoles, preparedPages } from "./switch";

/**
 * Whether offline work is on for an account. The Developer's switch, else `OFFLINE_MODE` (server environment), is `off` (or absent), `on`, the
 * roles it is on for (`worker,driver`), or `drain` (nothing new, but devices still send what they hold). It also needs its table (migration 20261227230000): without it the app
 * behaves as before, whatever the switch says, so work is never recorded on devices with nowhere to go.
 */
let ledger: Promise<boolean> | null = null;

export function ledgerReady(): Promise<boolean> {
  ledger ??= Promise.resolve(createSupabaseAdminClient().from("offline_operations").select("id").limit(1)).then(({ error }) => {
    if (error) ledger = null; // Asked again on the next page.
    return !error;
  }, () => { ledger = null; return false; });
  return ledger;
}

export async function offlineMode(role: SystemRoleKey | null): Promise<"on" | "drain" | null> {
  const { offline } = await loadControls();
  const mode = offlineRoles(offline)(role) ? "on" : isDraining(offline) && role ? "drain" : null;
  return mode && await ledgerReady() ? mode : null;
}

/** The page was read a moment before its frame is made; showing a change twice is prevented, missing one is not. */
const READ_BEFORE_MS = 10_000;

/** What a page of this account needs for offline work; null where it is off. */
export async function offlineSetup(user: CurrentUser): Promise<OfflineSetup | null> {
  const mode = await offlineMode(user.role);
  return mode && { mode, owner: { userId: user.id, role: user.role, branchId: user.branchId }, pages: preparedPages(user.role), dataAt: Date.now() - READ_BEFORE_MS };
}
