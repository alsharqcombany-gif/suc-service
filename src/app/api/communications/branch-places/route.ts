import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import type { BranchPlaces } from "@/features/tracking/branch-places";
import { activeZones, fetchZoneRecords, reportTrackingError } from "@/features/tracking/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/** Where the branches are, and which is the reader's own: a map for choosing a place opens on it (user request 2026-12-30). */
export async function GET() {
  const auth = await authorizeRequest("communications:manage", { readOnly: true });
  if (!auth.ok) return auth.response;
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const branches = activeZones(await fetchZoneRecords(createSupabaseAdminClient())).filter((zone) => zone.type === "branch");
    const body: BranchPlaces = { homeId: auth.user.branchId, branches: branches.map(({ id, name, lat, lng }) => ({ type: "branch", id, name, lat, lng })) };
    return NextResponse.json(body, { headers });
  } catch (error) {
    reportTrackingError("branchPlaces", error);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers });
  }
}
