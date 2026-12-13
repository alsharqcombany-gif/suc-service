import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { sortSaved, type SavedCard, type SavedEntry, type SavedKind, type SavedVehicle } from "./model";

/**
 * Bookmarks in the server-only `saved_items` table. Callers authorize
 * `saved:use`; every query is scoped to the caller's own rows.
 */

export class SavedStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`saved ${operation} failed (${code ?? "unknown"})`);
    this.name = "SavedStoreError";
    this.code = code;
  }
}

export function reportSavedError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `saved:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

const TABLE: Record<SavedKind, "vehicles" | "maintenance_cards"> = { vehicle: "vehicles", maintenance_card: "maintenance_cards" };

/** Ids the user saved, by kind. */
export async function savedIds(userId: string, kind: SavedKind): Promise<Set<string>> {
  const { data, error } = await createSupabaseAdminClient().from("saved_items").select("entity_id").eq("user_id", userId).eq("entity_type", kind).limit(5000);
  if (error) throw new SavedStoreError("ids", error.code);
  return new Set(((data ?? []) as { entity_id: string }[]).map((row) => row.entity_id));
}

/** Saves or removes one bookmark. Idempotent. "notFound" when the record does not exist. */
export async function setSaved(userId: string, kind: SavedKind, id: string, saved: boolean): Promise<"ok" | "notFound"> {
  const client = createSupabaseAdminClient();
  if (!saved) {
    const { error } = await client.from("saved_items").delete().eq("user_id", userId).eq("entity_type", kind).eq("entity_id", id);
    if (error) throw new SavedStoreError("remove", error.code);
    return "ok";
  }
  const exists = await client.from(TABLE[kind]).select("id").eq("id", id).maybeSingle();
  if (exists.error) throw new SavedStoreError("exists", exists.error.code);
  if (!exists.data) return "notFound";
  const { error } = await client.from("saved_items").upsert({ user_id: userId, entity_type: kind, entity_id: id }, { onConflict: "user_id,entity_type,entity_id", ignoreDuplicates: true });
  if (error) throw new SavedStoreError("save", error.code);
  return "ok";
}

type VehicleRow = { id: string; plate_number: string; status: string; description: string | null; branch_id: string | null; branch: { name: string } | null };
type CardRow = { id: string; card_number: number; title: string; stage: string; updated_at: string; vehicle: { plate_number: string } | null; branch: { name: string } | null };

/** The user's bookmarks with current details. Bookmarks whose record no longer exists are left out. */
export async function listSaved(userId: string): Promise<SavedEntry[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("saved_items").select("entity_type,entity_id,created_at").eq("user_id", userId)
    .in("entity_type", ["vehicle", "maintenance_card"]).order("created_at", { ascending: false }).limit(1000);
  if (error) throw new SavedStoreError("list", error.code);
  const rows = (data ?? []) as { entity_type: SavedKind; entity_id: string; created_at: string }[];
  const savedAt = new Map(rows.map((row) => [`${row.entity_type}:${row.entity_id}`, row.created_at]));
  const vehicleIds = rows.filter((row) => row.entity_type === "vehicle").map((row) => row.entity_id);
  const cardIds = rows.filter((row) => row.entity_type === "maintenance_card").map((row) => row.entity_id);
  const [vehicles, cards] = await Promise.all([
    vehicleIds.length
      ? client.from("vehicles").select("id,plate_number,status,description,branch_id,branch:branches(name)").in("id", vehicleIds)
      : Promise.resolve({ data: [], error: null }),
    cardIds.length
      ? client.from("maintenance_cards").select("id,card_number,title,stage,updated_at,vehicle:vehicles(plate_number),branch:branches(name)").in("id", cardIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (vehicles.error) throw new SavedStoreError("vehicles", vehicles.error.code);
  if (cards.error) throw new SavedStoreError("cards", cards.error.code);
  const entries: SavedEntry[] = [
    ...((vehicles.data ?? []) as unknown as VehicleRow[]).map((row): SavedVehicle => ({
      kind: "vehicle", id: row.id, savedAt: savedAt.get(`vehicle:${row.id}`) ?? "", plate: row.plate_number, branchId: row.branch_id, branch: row.branch?.name ?? null, status: row.status, description: row.description,
    })),
    ...((cards.data ?? []) as unknown as CardRow[]).map((row): SavedCard => ({
      kind: "maintenance_card", id: row.id, savedAt: savedAt.get(`maintenance_card:${row.id}`) ?? "", number: Number(row.card_number), title: row.title,
      plate: row.vehicle?.plate_number ?? null, branch: row.branch?.name ?? null, stage: row.stage, updatedAt: row.updated_at,
    })),
  ];
  return sortSaved(entries);
}
