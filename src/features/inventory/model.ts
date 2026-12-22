/**
 * Branch inventory (المخزون, user request 2026-12-22): the spare parts a branch holds. Its Maintenance
 * Supervisor adds items and records parts in (bought, received) and out (used, optionally on a
 * maintenance card of the branch); the Admin sees every branch read-only. Quantities follow the
 * movements and never go below zero (migration 20261222200000).
 */

export const INVENTORY_UNITS = ["piece", "set", "liter", "box", "meter", "kg"] as const;
export type InventoryUnit = (typeof INVENTORY_UNITS)[number];
export type MovementKind = "in" | "out";

export const ITEM_NAME_MAX = 120;
export const PART_NUMBER_MAX = 60;
export const NOTE_MAX = 500;
/** Movements listed per item (newest first). */
export const MOVEMENT_LIMIT = 50;

export type InventoryError =
  | "invalidName" | "invalidPartNumber" | "invalidUnit" | "invalidQuantity" | "invalidCost" | "invalidNote" | "invalidCard"
  | "duplicateItem" | "insufficientStock" | "cardOtherBranch" | "notFound" | "noBranch" | "forbidden" | "failed";

export type InventoryItem = Readonly<{
  id: string;
  branchId: string;
  branchName: string;
  name: string;
  partNumber: string | null;
  unit: InventoryUnit;
  quantity: number;
  unitCost: number | null;
  minQuantity: number | null;
  updatedAt: string;
}>;

export type InventoryMovement = Readonly<{
  id: string;
  itemId: string;
  itemName: string;
  kind: MovementKind;
  quantity: number;
  quantityAfter: number;
  unitCost: number | null;
  card: Readonly<{ id: string; number: number }> | null;
  walletEntryNumber: number | null;
  note: string | null;
  actor: string;
  createdAt: string;
}>;

export function isInventoryUnit(value: unknown): value is InventoryUnit {
  return (INVENTORY_UNITS as readonly unknown[]).includes(value);
}

/** At or below its minimum (only when a minimum is set). */
export function isLowStock(item: Pick<InventoryItem, "quantity" | "minQuantity">): boolean {
  return item.minQuantity !== null && item.quantity <= item.minQuantity;
}

/** Value of the stock held (unknown cost counts as zero). */
export function stockValue(items: readonly Pick<InventoryItem, "quantity" | "unitCost">[]): number {
  return Math.round(items.reduce((total, item) => total + item.quantity * (item.unitCost ?? 0), 0) * 100) / 100;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const ascii = (value: string) => value.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0)).replace(/٫/g, ".");

function text(value: unknown, min: number, max: number): string | null {
  const trimmed = (typeof value === "string" ? value.trim() : "").replace(/[ \t]+/g, " ");
  return trimmed.length < min || trimmed.length > max ? null : trimmed;
}

/** A non-negative decimal with at most two places up to `max`, as a fixed string; "" → null value. */
function decimal(value: unknown, max: number, allowZero: boolean): { ok: true; value: string | null } | { ok: false } {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? ascii(value.trim()) : "";
  if (raw === "") return { ok: true, value: null };
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) return { ok: false };
  const amount = Number(`${match[1]}.${match[2] ?? "0"}`);
  if (amount > max || (!allowZero && amount <= 0)) return { ok: false };
  return { ok: true, value: amount.toFixed(2) };
}

export type ItemInput = Readonly<{ name: string; partNumber: string | null; unit: InventoryUnit; unitCost: string | null; minQuantity: string | null }>;

export function parseItemInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: ItemInput } | { ok: false; error: InventoryError } {
  const name = text(raw.name, 2, ITEM_NAME_MAX);
  if (!name) return { ok: false, error: "invalidName" };
  const partText = typeof raw.partNumber === "string" ? raw.partNumber.trim() : "";
  const partNumber = partText === "" ? null : text(partText, 1, PART_NUMBER_MAX);
  if (partText !== "" && !partNumber) return { ok: false, error: "invalidPartNumber" };
  if (!isInventoryUnit(raw.unit)) return { ok: false, error: "invalidUnit" };
  const cost = decimal(raw.unitCost, 10_000_000, true);
  if (!cost.ok) return { ok: false, error: "invalidCost" };
  const min = decimal(raw.minQuantity, 1_000_000, true);
  if (!min.ok) return { ok: false, error: "invalidQuantity" };
  return { ok: true, value: { name, partNumber, unit: raw.unit, unitCost: cost.value, minQuantity: min.value } };
}

export type MovementInput = Readonly<{
  requestId: string;
  itemId: string;
  kind: MovementKind;
  quantity: string;
  unitCost: string | null;
  cardId: string | null;
  note: string | null;
}>;

export function parseMovementInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: MovementInput } | { ok: false; error: InventoryError } {
  if (!isUuid(raw.requestId)) return { ok: false, error: "failed" };
  if (!isUuid(raw.itemId)) return { ok: false, error: "notFound" };
  if (raw.kind !== "in" && raw.kind !== "out") return { ok: false, error: "failed" };
  const quantity = decimal(raw.quantity, 1_000_000, false);
  if (!quantity.ok || quantity.value === null) return { ok: false, error: "invalidQuantity" };
  const cost = raw.kind === "in" ? decimal(raw.unitCost, 10_000_000, true) : { ok: true as const, value: null };
  if (!cost.ok) return { ok: false, error: "invalidCost" };
  const cardText = raw.kind === "out" && typeof raw.cardId === "string" ? raw.cardId.trim() : "";
  if (cardText !== "" && !isUuid(cardText)) return { ok: false, error: "invalidCard" };
  const noteText = typeof raw.note === "string" ? raw.note.trim() : "";
  const note = noteText === "" ? null : text(noteText, 1, NOTE_MAX);
  if (noteText !== "" && !note) return { ok: false, error: "invalidNote" };
  return { ok: true, value: { requestId: raw.requestId, itemId: raw.itemId, kind: raw.kind, quantity: quantity.value, unitCost: cost.value, cardId: cardText || null, note } };
}

/** A known business error raised by the inventory triggers. */
export function inventoryErrorFromDb(message: string | undefined): InventoryError | null {
  if (!message) return null;
  if (message.includes("suc:insufficient_stock")) return "insufficientStock";
  if (message.includes("suc:card_other_branch")) return "cardOtherBranch";
  if (message.includes("suc:not_found")) return "notFound";
  return null;
}
