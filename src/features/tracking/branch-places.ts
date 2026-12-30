export type BranchPlace = Readonly<{ type: "branch"; id: string; name: string; lat: number; lng: number }>;

export type BranchPlaces = Readonly<{
  /** The reader's own branch; null for accounts without one. */
  homeId: string | null;
  branches: readonly BranchPlace[];
}>;

export const NO_BRANCH_PLACES: BranchPlaces = { homeId: null, branches: [] };
/** The map waits for the branches so that it opens in the right place, but never long. */
const TIMEOUT_MS = 4_000;

/** Never fails: without the branches the map still opens and any place can be chosen. */
export async function readBranchPlaces(): Promise<BranchPlaces> {
  try {
    const response = await fetch("/api/communications/branch-places", { credentials: "same-origin", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return response.ok ? ((await response.json()) as BranchPlaces) : NO_BRANCH_PLACES;
  } catch {
    return NO_BRANCH_PLACES;
  }
}
