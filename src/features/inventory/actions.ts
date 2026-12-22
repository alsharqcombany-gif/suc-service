"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { cardInScope } from "@/features/maintenance/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseItemInput, parseMovementInput, type InventoryError } from "./model";
import { createItem, recordMovement, reportInventoryError, updateItem } from "./server";

/**
 * Branch inventory actions (`inventory:manage`, the Maintenance Supervisor). The branch is always the
 * session's server-held branch, never one the browser names.
 */

type Result = { ok: true; id: string } | { ok: false; error: InventoryError };

function refresh() {
  revalidatePath("/[locale]/supervisor/[section]", "page");
  revalidatePath("/[locale]/admin/[section]", "page");
}

async function manager() {
  const auth = await authorize("inventory:manage");
  if (!auth.ok) return { ok: false as const, error: "forbidden" as const };
  if (!auth.user.branchId) return { ok: false as const, error: "noBranch" as const };
  return { ok: true as const, userId: auth.user.id, branchId: auth.user.branchId };
}

export async function saveInventoryItemAction(itemId: unknown, raw: unknown): Promise<Result> {
  const parsed = parseItemInput(raw && typeof raw === "object" ? raw as Record<string, unknown> : {});
  if (!parsed.ok) return parsed;
  const actor = await manager();
  if (!actor.ok) return actor;
  try {
    const result = typeof itemId === "string" && itemId
      ? await updateItem(actor.branchId, itemId, parsed.value)
      : await createItem(actor.userId, actor.branchId, parsed.value);
    if (result.ok) refresh();
    return result;
  } catch (error) {
    reportInventoryError("save", error);
    return { ok: false, error: "failed" };
  }
}

/** Parts in or out; a card named on a use must be in the supervisor's scope (their branch). */
export async function recordInventoryMovementAction(raw: unknown): Promise<Result> {
  const parsed = parseMovementInput(raw && typeof raw === "object" ? raw as Record<string, unknown> : {});
  if (!parsed.ok) return parsed;
  const actor = await manager();
  if (!actor.ok) return actor;
  try {
    const client = createSupabaseAdminClient();
    const result = await recordMovement(actor.userId, actor.branchId, parsed.value, (cardId) => cardInScope(client, { id: actor.userId, unrestricted: false }, cardId));
    if (result.ok) refresh();
    return result;
  } catch (error) {
    reportInventoryError("movement", error);
    return { ok: false, error: "failed" };
  }
}
