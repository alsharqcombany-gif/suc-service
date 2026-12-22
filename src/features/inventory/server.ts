import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadAccounts } from "@/features/auth/account-directory";
import { accountLabel } from "@/features/auth/display-name";
import { readAll } from "@/lib/supabase/read-all";
import {
  MOVEMENT_LIMIT,
  inventoryErrorFromDb,
  type InventoryError,
  type InventoryItem,
  type InventoryMovement,
  type InventoryUnit,
  type ItemInput,
  type MovementInput,
} from "./model";

/**
 * Branch inventory (migration 20261222200000). Server-only tables; callers authorize first:
 * `inventory:manage` (the supervisor, always their own server-held branch, passed in from the session)
 * or `inventory:view` (the Admin, every branch, read only). Quantities are moved by the database.
 */

export class InventoryStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`inventory ${operation} failed (${code ?? "unknown"})`);
    this.name = "InventoryStoreError";
    this.code = code;
  }
}

export function reportInventoryError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `inventory:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    code: error instanceof InventoryStoreError ? error.code : undefined,
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

const num = (value: number | string | null | undefined) => Number(value ?? 0);
const numOrNull = (value: number | string | null) => (value === null ? null : Number(value));

type ItemRow = {
  id: string; branch_id: string; name: string; part_number: string | null; unit: InventoryUnit; quantity: number | string;
  unit_cost_sar: number | string | null; min_quantity: number | string | null; updated_at: string; branch: { name: string } | null;
};
const ITEM_COLUMNS = "id,branch_id,name,part_number,unit,quantity,unit_cost_sar,min_quantity,updated_at,branch:branches(name)";

function toItem(row: ItemRow): InventoryItem {
  return {
    id: row.id, branchId: row.branch_id, branchName: row.branch?.name ?? "—", name: row.name, partNumber: row.part_number, unit: row.unit,
    quantity: num(row.quantity), unitCost: numOrNull(row.unit_cost_sar), minQuantity: numOrNull(row.min_quantity), updatedAt: row.updated_at,
  };
}

type MovementRow = {
  id: string; item_id: string; kind: "in" | "out"; quantity: number | string; quantity_after: number | string; unit_cost_sar: number | string | null;
  maintenance_card_id: string | null; note: string | null; actor_id: string; created_at: string;
  item: { name: string } | null; card: { card_number: number | string } | null; entry: { number: number | string } | null;
};
const MOVEMENT_COLUMNS = "id,item_id,kind,quantity,quantity_after,unit_cost_sar,maintenance_card_id,note,actor_id,created_at,item:inventory_items(name),card:maintenance_cards(card_number),entry:supervisor_wallet_entries(number)";

export type InventoryData = Readonly<{
  items: InventoryItem[];
  movements: InventoryMovement[];
  branches: Readonly<{ id: string; name: string }>[];
}>;

/**
 * Items (by name) and the latest movements of one branch, or of every branch (`branchId` null, the
 * Admin's read-only view; `filterBranch` narrows it).
 */
export async function loadInventory(branchId: string | null, filterBranch: string | null = null): Promise<InventoryData> {
  const client = createSupabaseAdminClient();
  const scope = branchId ?? filterBranch;
  const [items, movements, branches] = await Promise.all([
    readAll((from, to) => {
      let query = client.from("inventory_items").select(ITEM_COLUMNS).order("name").order("id").range(from, to);
      if (scope) query = query.eq("branch_id", scope);
      return query;
    }),
    (() => {
      let query = client.from("inventory_movements").select(MOVEMENT_COLUMNS).order("created_at", { ascending: false }).limit(MOVEMENT_LIMIT);
      if (scope) query = query.eq("branch_id", scope);
      return query;
    })(),
    branchId ? Promise.resolve({ data: [], error: null }) : client.from("branches").select("id,name").order("name"),
  ]);
  if (items.error) throw new InventoryStoreError("items", items.error.code);
  if (movements.error) throw new InventoryStoreError("movements", movements.error.code);
  if (branches.error) throw new InventoryStoreError("branches", branches.error.code);
  const rows = (movements.data ?? []) as unknown as MovementRow[];
  const users = rows.length ? await loadAccounts(client, { ids: rows.map((row) => row.actor_id) }).catch((error: { code?: string }) => { throw new InventoryStoreError("names", error.code); }) : [];
  const names = new Map(users.map((user) => [user.id, accountLabel(user)]));
  return {
    items: ((items.data ?? []) as unknown as ItemRow[]).map(toItem),
    movements: rows.map((row) => ({
      id: row.id, itemId: row.item_id, itemName: row.item?.name ?? "—", kind: row.kind, quantity: num(row.quantity), quantityAfter: num(row.quantity_after),
      unitCost: numOrNull(row.unit_cost_sar), card: row.maintenance_card_id && row.card ? { id: row.maintenance_card_id, number: num(row.card.card_number) } : null,
      walletEntryNumber: row.entry ? num(row.entry.number) : null, note: row.note, actor: names.get(row.actor_id) ?? "—", createdAt: row.created_at,
    })),
    branches: (branches.data ?? []) as { id: string; name: string }[],
  };
}

type Result = { ok: true; id: string } | { ok: false; error: InventoryError };

/** Adds an item to the branch (quantity 0; parts come in by movements). */
export async function createItem(actorId: string, branchId: string, input: ItemInput): Promise<Result> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("inventory_items").insert({
    branch_id: branchId, name: input.name, part_number: input.partNumber, unit: input.unit, unit_cost_sar: input.unitCost, min_quantity: input.minQuantity, created_by: actorId,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { ok: false, error: "duplicateItem" };
    throw new InventoryStoreError("create", error.code);
  }
  return { ok: true, id: (data as { id: string }).id };
}

/** Edits an item of the branch (never its quantity or branch). */
export async function updateItem(branchId: string, itemId: string, input: ItemInput): Promise<Result> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("inventory_items")
    .update({ name: input.name, part_number: input.partNumber, unit: input.unit, unit_cost_sar: input.unitCost, min_quantity: input.minQuantity })
    .eq("id", itemId).eq("branch_id", branchId).select("id");
  if (error) {
    if (error.code === "23505") return { ok: false, error: "duplicateItem" };
    throw new InventoryStoreError("update", error.code);
  }
  return (data ?? []).length ? { ok: true, id: itemId } : { ok: false, error: "notFound" };
}

/** Parts in or out of an item of the branch. A retried request (same id) is a no-op. A card must be the supervisor's. */
export async function recordMovement(actorId: string, branchId: string, input: MovementInput, cardAllowed: (cardId: string) => Promise<boolean>): Promise<Result> {
  const client = createSupabaseAdminClient();
  const item = await client.from("inventory_items").select("id").eq("id", input.itemId).eq("branch_id", branchId).maybeSingle();
  if (item.error) throw new InventoryStoreError("item", item.error.code);
  if (!item.data) return { ok: false, error: "notFound" };
  if (input.cardId && !(await cardAllowed(input.cardId))) return { ok: false, error: "invalidCard" };
  const { error } = await client.from("inventory_movements").insert({
    request_id: input.requestId, item_id: input.itemId, branch_id: branchId, kind: input.kind, quantity: input.quantity,
    quantity_after: 0, unit_cost_sar: input.unitCost, maintenance_card_id: input.cardId, note: input.note, actor_id: actorId,
  });
  if (error) {
    if (error.code === "23505") return { ok: true, id: input.itemId };
    const known = inventoryErrorFromDb(error.message);
    if (known) return { ok: false, error: known };
    throw new InventoryStoreError("movement", error.code);
  }
  return { ok: true, id: input.itemId };
}

/**
 * Spare parts bought with a spending entry go into the branch inventory: an existing item of the
 * branch, or a new one by name (an item with the same name is reused). The unit cost is the amount
 * divided by the quantity. False when the item is not the branch's.
 */
export async function addPartsFromSpending(client: SupabaseClient, input: Readonly<{
  actorId: string; branchId: string; entryId: string; amount: number;
  parts: Readonly<{ itemId: string | null; newName: string | null; unit: string; quantity: string }>;
}>): Promise<boolean> {
  let itemId = input.parts.itemId;
  if (itemId) {
    const found = await client.from("inventory_items").select("id").eq("id", itemId).eq("branch_id", input.branchId).maybeSingle();
    if (found.error) throw new InventoryStoreError("partsItem", found.error.code);
    if (!found.data) return false;
  } else if (input.parts.newName) {
    const existing = await client.from("inventory_items").select("id").eq("branch_id", input.branchId).ilike("name", input.parts.newName.replace(/[%_\\]/g, (c) => `\\${c}`)).is("part_number", null).maybeSingle();
    if (existing.error) throw new InventoryStoreError("partsFind", existing.error.code);
    if (existing.data) itemId = (existing.data as { id: string }).id;
    else {
      const created = await client.from("inventory_items").insert({ branch_id: input.branchId, name: input.parts.newName, unit: input.parts.unit, created_by: input.actorId }).select("id").single();
      if (created.error) throw new InventoryStoreError("partsCreate", created.error.code);
      itemId = (created.data as { id: string }).id;
    }
  }
  if (!itemId) return false;
  const quantity = Number(input.parts.quantity);
  const { error } = await client.from("inventory_movements").insert({
    request_id: randomUUID(), item_id: itemId, branch_id: input.branchId, kind: "in", quantity: input.parts.quantity, quantity_after: 0,
    unit_cost_sar: quantity > 0 ? (Math.round((input.amount / quantity) * 100) / 100).toFixed(2) : null,
    wallet_entry_id: input.entryId, actor_id: input.actorId,
  });
  if (error) throw new InventoryStoreError("partsMovement", error.code);
  return true;
}
