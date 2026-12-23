"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { accountErrorOf, parseAccountReason, type AccountError } from "./model";
import { reportAccountError } from "./server";

/**
 * Suspend, schedule deletion, restore (user decisions 2026-12-22; buttons on a person's profile from the
 * Admin branch page, 2026-12-23). `accounts:manage` is the Admin's only; the database functions check
 * again that the caller is an active Admin and refuse their own account, the Developer, the last Admin,
 * and (deletion) open responsibilities or a non-zero balance.
 */

export type AccountActionResult = { ok: true } | { ok: false; error: AccountError };

async function run(source: string, operation: (adminId: string) => PromiseLike<{ error: { message?: string } | null }>): Promise<AccountActionResult> {
  const auth = await authorize("accounts:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const { error } = await operation(auth.user.id);
    if (error) {
      const code = accountErrorOf(error.message);
      if (code === "failed") reportAccountError(source, new Error(error.message));
      return { ok: false, error: code };
    }
  } catch (error) {
    reportAccountError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/admin/[section]/[id]", "page");
  revalidatePath("/[locale]/admin/[section]/[id]/[kind]/[itemId]", "page");
  return { ok: true };
}

/** Immediate: the account is signed out everywhere and can do nothing until restored. */
export async function suspendAccount(userId: unknown, reason: unknown): Promise<AccountActionResult> {
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  const text = parseAccountReason(reason);
  if (!text) return { ok: false, error: "reason" };
  return run("suspend", (adminId) => createSupabaseAdminClient().rpc("account_suspend", { p_user: userId, p_admin: adminId, p_reason: text }));
}

/** The personal data is erased 30 days later; restorable until then. */
export async function scheduleAccountDeletion(userId: unknown, reason: unknown): Promise<AccountActionResult> {
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  const text = parseAccountReason(reason);
  if (!text) return { ok: false, error: "reason" };
  return run("scheduleDeletion", (adminId) => createSupabaseAdminClient().rpc("account_schedule_deletion", { p_user: userId, p_admin: adminId, p_reason: text }));
}

/** A suspended account, or one awaiting deletion, becomes active again as it was. */
export async function restoreAccount(userId: unknown): Promise<AccountActionResult> {
  if (!isUuid(userId)) return { ok: false, error: "notFound" };
  return run("restore", (adminId) => createSupabaseAdminClient().rpc("account_restore", { p_user: userId, p_admin: adminId }));
}
