"use server";

import { loadBranchDetail, type BranchDetail } from "./detail";

/** Loads a branch's vehicles and team for the Admin branch page (checks `branches:manage`). */
export async function fetchBranchDetail(branchId: string): Promise<{ ok: true; detail: BranchDetail } | { ok: false; reason: "forbidden" | "unavailable" }> {
  return loadBranchDetail(String(branchId));
}
