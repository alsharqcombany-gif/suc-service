import { parseItemInput, type InventoryItem } from "../inventory/model";
import { isUnsent, type OfflineOp } from "./model";

export type LocalItem = InventoryItem & Readonly<{ onDevice?: boolean }>;
const number = (value: unknown) => { const parsed = Number(String(value ?? "").replace(",", ".")); return Number.isFinite(parsed) ? parsed : 0; };

/** The branch's parts with those added, edited and moved on the device. The server counts again when they arrive. */
export function overlayItems(items: readonly InventoryItem[], shown: readonly OfflineOp[]): readonly LocalItem[] {
  const mine = shown.filter((op) => op.kind === "inventory.item" || op.kind === "inventory.move").sort((a, b) => a.seq - b.seq);
  if (mine.length === 0) return items;
  let next: LocalItem[] = [...items];
  for (const op of mine) {
    const onDevice = isUnsent(op);
    if (op.kind === "inventory.item") {
      const parsed = parseItemInput((op.payload.input ?? {}) as Record<string, unknown>);
      if (!parsed.ok || !op.entityId) continue;
      const { name, partNumber, unit, unitCost, minQuantity } = parsed.value;
      const changed = { name, partNumber, unit, unitCost: unitCost === null ? null : Number(unitCost), minQuantity: minQuantity === null ? null : Number(minQuantity) };
      if (next.some((item) => item.id === op.entityId)) next = next.map((item) => (item.id === op.entityId ? { ...item, ...changed, onDevice: onDevice || item.onDevice } : item));
      else if (op.payload.create === true) next = [{ id: op.entityId, branchId: op.branchId ?? "", branchName: "", quantity: 0, updatedAt: new Date(op.capturedAt).toISOString(), ...changed, onDevice }, ...next];
    } else {
      // Once the server applied it, its own count on the page may include it already: only what was not sent is added.
      if (!onDevice) continue;
      const amount = number(op.payload.quantity) * (op.payload.kind === "out" ? -1 : 1);
      next = next.map((item) => (item.id === op.payload.itemId ? { ...item, quantity: Math.max(0, item.quantity + amount), onDevice: true } : item));
    }
  }
  return next;
}
