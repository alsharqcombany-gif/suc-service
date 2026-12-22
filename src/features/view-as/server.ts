import "server-only";
import type { User } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { listBranchOptions, type BranchOption } from "@/features/maintenance/server";
import { effectiveRoleOf, serverBranchId } from "@/features/auth/session";
import { isBannedUntil, isViewAsRole, type ViewAsCandidate, type ViewAsRole } from "./model";
import { accountDisplayName } from "@/features/auth/display-name";
import { loadAccounts } from "@/features/auth/account-directory";

/** Upper bound of accounts read for the dialog (same page size as the other account lists). */

export class ViewAsStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`view-as ${operation} failed (${code ?? "unknown"})`);
    this.name = "ViewAsStoreError";
    this.code = code;
  }
}

export function reportViewAsError(operation: string, error: unknown): void {
  console.error(JSON.stringify({
    level: "error",
    source: "view-as",
    operation,
    errorName: error instanceof Error ? error.name : "unknown",
    code: error instanceof ViewAsStoreError ? error.code : undefined,
  }));
}

type ViewableUser = Pick<User, "id" | "app_metadata" | "user_metadata"> & { email?: string | null; banned_until?: string | null };

function isBanned(user: ViewableUser, now: number): boolean {
  return isBannedUntil((user as { banned_until?: unknown }).banned_until, now);
}

function displayName(user: ViewableUser): string | null {
  return accountDisplayName(user);
}

/** An account that may be viewed: an eligible role, a name, and not banned. */
export function viewableAccount(user: ViewableUser, now: number): ViewAsCandidate | null {
  const role = effectiveRoleOf(user);
  const name = displayName(user);
  if (!isViewAsRole(role) || !name || isBanned(user, now)) return null;
  return { id: user.id, name, role, branchId: serverBranchId(user.app_metadata) };
}

export type ViewAsOptions = Readonly<{ branches: BranchOption[]; people: ViewAsCandidate[] }>;

const ROLE_ORDER: Readonly<Record<ViewAsRole, number>> = { worker: 0, supervisor: 1, followup: 2, driver: 3, carwash: 4, applications: 5 };

/** Accounts the dialog offers, by role then name, and the active branches. The caller authorizes `accounts:view-as`. */
export async function loadViewAsOptions(now: number = Date.now()): Promise<ViewAsOptions> {
  const client = createSupabaseAdminClient();
  const [branches, users] = await Promise.all([
    listBranchOptions(client),
    loadAccounts(client, { roles: ["worker", "supervisor", "followup", "driver", "carwash", "applications"] }).catch((error: { code?: string }) => { throw new ViewAsStoreError("accounts", error.code); }),
  ]);
  const people = users
    .map((user) => viewableAccount(user, now))
    .filter((person): person is ViewAsCandidate => person !== null)
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.name.localeCompare(b.name, "ar"));
  return { branches, people };
}

/** The account to view, re-read from Auth; null when it does not exist or may not be viewed. */
export async function loadViewAsTarget(id: string, now: number = Date.now()): Promise<ViewAsCandidate | null> {
  const { data, error } = await createSupabaseAdminClient().auth.admin.getUserById(id);
  if (error || !data.user) return null;
  return viewableAccount(data.user, now);
}
