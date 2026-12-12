"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { parseReversalInput, parseVaultInput, riyadhToday, type VaultError } from "./model";
import { recordTransaction, reportVaultError, reverseTransaction } from "./server";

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
