"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isVaultKind, parseMonthFilter, parseReversalInput, parseVaultInput, riyadhToday, type VaultError, type VaultTransaction } from "./model";
import { loadVaultHistory, recordTransaction, reportVaultError, reverseTransaction } from "./server";

/**
 * The Vault history after transaction `after` (its number), with the page's filters (kind and
 * month; null = all), for "Load more" (`vault:manage`, read-only; 2026-12-17). Inputs checked here.
 */
export async function loadMoreVaultHistory(filters: unknown, after: unknown): Promise<{ ok: true; items: VaultTransaction[]; hasMore: boolean } | { ok: false }> {
  const value = filters && typeof filters === "object" ? filters as Record<string, unknown> : null;
  const kind = value?.kind ?? null;
  const month = value?.month ?? null;
  if (!(kind === null || isVaultKind(kind)) || !(month === null || parseMonthFilter(month) === month)) return { ok: false };
  if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 1) return { ok: false };
  const auth = await authorize("vault:manage", { readOnly: true });
  if (!auth.ok) return { ok: false };
  try {
    const page = await loadVaultHistory({ kind, month: month as string | null }, after);
    return { ok: true, items: page.items, hasMore: page.hasMore };
  } catch (error) {
    reportVaultError("history-page", error);
    return { ok: false };
  }
}

type ActionResult = { ok: true; number: number } | { ok: false; error: VaultError };

/** Records a Vault transaction (`vault:manage`: Admin, Developer). The recorder is always the signed-in account. */
export async function recordVaultTransaction(raw: Readonly<Record<string, unknown>>): Promise<ActionResult> {
  const parsed = parseVaultInput(raw && typeof raw === "object" ? raw : {});
  if (!parsed.ok) return parsed;
  const auth = await authorize("vault:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await recordTransaction(auth.user.id, parsed.value);
    if (result.ok) revalidatePath("/[locale]/admin/[section]", "page");
    return result;
  } catch (error) {
    reportVaultError("record", error);
    return { ok: false, error: "failed" };
  }
}

/** Reverses a Vault transaction with a reason (`vault:manage`). */
export async function reverseVaultTransaction(raw: Readonly<Record<string, unknown>>): Promise<ActionResult> {
  const parsed = parseReversalInput(raw && typeof raw === "object" ? raw : {});
  if (!parsed.ok) return parsed;
  const auth = await authorize("vault:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await reverseTransaction(auth.user.id, parsed.value, riyadhToday());
    if (result.ok) revalidatePath("/[locale]/admin/[section]", "page");
    return result;
  } catch (error) {
    reportVaultError("reverse", error);
    return { ok: false, error: "failed" };
  }
}
