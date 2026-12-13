/**
 * Bookmarks (Follow-up and Admin Saved pages). Only vehicles and maintenance
 * cards can be saved from the UI, as in the Follow-up prototype; the Admin
 * saves vehicles only, from the branch vehicle profile (2026-12-13). The table
 * also allows other entity types that no page saves yet.
 */

export const SAVED_KINDS = ["vehicle", "maintenance_card"] as const;
export type SavedKind = (typeof SAVED_KINDS)[number];

export function isSavedKind(value: unknown): value is SavedKind {
  return typeof value === "string" && (SAVED_KINDS as readonly string[]).includes(value);
}

export type SavedVehicle = Readonly<{ kind: "vehicle"; id: string; savedAt: string; plate: string; branchId: string | null; branch: string | null; status: string; description: string | null }>;
export type SavedCard = Readonly<{ kind: "maintenance_card"; id: string; savedAt: string; number: number; title: string; plate: string | null; branch: string | null; stage: string; updatedAt: string }>;
export type SavedEntry = SavedVehicle | SavedCard;

/** Newest bookmark first. */
export function sortSaved(entries: readonly SavedEntry[]): SavedEntry[] {
  return [...entries].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt) || a.id.localeCompare(b.id));
}

export function filterSaved(entries: readonly SavedEntry[], kind: SavedKind | "all"): SavedEntry[] {
  return kind === "all" ? [...entries] : entries.filter((entry) => entry.kind === kind);
}
