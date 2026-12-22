"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { isUuid, parseLinkInput, parseText, REASON_MAX, type BankLink, type WalletEntry, type WalletError } from "./model";
import { SMS_MAX_LENGTH } from "./sms";
import { linkBankAccount, loadEntries, pasteBankText, reportWalletError, reverseEntry, unlinkBankAccount, type TextResult } from "./server";

/**
 * Bank account actions (2026-12-22). The account is always the signed-in supervisor's (`wallet:own`);
 * reversing needs `wallet:review` (Admin). Inputs are checked here, rules again in the database.
 */

function refresh() {
  revalidatePath("/[locale]/supervisor/[section]", "page");
  revalidatePath("/[locale]/admin/[section]", "page");
}

/** Links or relinks the bank account; the private address token is returned once, for the setup steps. */
export async function linkBankAccountAction(raw: unknown): Promise<{ ok: true; token: string; link: BankLink } | { ok: false; error: WalletError }> {
  const parsed = parseLinkInput(raw && typeof raw === "object" ? raw as Record<string, unknown> : {});
  if (!parsed.ok) return parsed;
  const auth = await authorize("wallet:own");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await linkBankAccount(auth.user.id, parsed.value);
    refresh();
    return { ok: true, ...result };
  } catch (error) {
    reportWalletError("link", error);
    return { ok: false, error: "failed" };
  }
}

export async function unlinkBankAccountAction(): Promise<{ ok: boolean }> {
  const auth = await authorize("wallet:own");
  if (!auth.ok) return { ok: false };
  try {
    await unlinkBankAccount(auth.user.id);
    refresh();
    return { ok: true };
  } catch (error) {
    reportWalletError("unlink", error);
    return { ok: false };
  }
}

/** A bank text pasted by the supervisor (when the phone did not forward it). */
export async function pasteBankTextAction(text: unknown): Promise<{ ok: true; result: TextResult } | { ok: false; error: WalletError }> {
  if (typeof text !== "string" || text.trim().length < 8 || text.length > SMS_MAX_LENGTH) return { ok: false, error: "invalidMessage" };
  const auth = await authorize("wallet:own");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await pasteBankText(auth.user.id, text);
    if (result.outcome === "recorded") refresh();
    return { ok: true, result };
  } catch (error) {
    reportWalletError("paste", error);
    return { ok: false, error: "failed" };
  }
}

/** The Admin reverses an entry with a reason (`wallet:review`). */
export async function reverseWalletEntryAction(raw: unknown): Promise<{ ok: true; number: number } | { ok: false; error: WalletError }> {
  const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  if (!isUuid(value.entryId)) return { ok: false, error: "notFound" };
  const reason = parseText(value.reason, 2, REASON_MAX);
  if (!reason) return { ok: false, error: "invalidReason" };
  const auth = await authorize("wallet:review");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await reverseEntry(auth.user.id, value.entryId, reason);
    if (result.ok) refresh();
    return result;
  } catch (error) {
    reportWalletError("reverse", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * "Load more" entries after entry number `after`: the reader's own (`wallet:own`), or with
 * `wallet:review` any supervisor's (`userId`, null = all) and month.
 */
export async function loadMoreWalletEntries(filters: unknown, after: unknown): Promise<{ ok: true; items: WalletEntry[]; hasMore: boolean } | { ok: false }> {
  if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 1) return { ok: false };
  const value = filters && typeof filters === "object" ? filters as Record<string, unknown> : {};
  const month = typeof value.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value.month) ? value.month : null;
  const auth = await authorize(undefined, { readOnly: true });
  if (!auth.ok) return { ok: false };
  const review = hasPermission(auth.user.role, "wallet:review") && value.scope === "review";
  if (!review && !hasPermission(auth.user.role, "wallet:own")) return { ok: false };
  const userId = review ? (isUuid(value.userId) ? value.userId : null) : auth.user.id;
  try {
    const page = await loadEntries({ userId, month }, after);
    return { ok: true, ...page };
  } catch (error) {
    reportWalletError("more", error);
    return { ok: false };
  }
}
