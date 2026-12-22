import { NextResponse } from "next/server";
import { isContactId } from "@/features/communications/model";
import { loadCommunications } from "@/features/communications/server";

/**
 * The contact list and groups again, only `?id=` (one contact), `?only=groups`, or `?only=closedGroups`
 * (null when it cannot be read). `loadCommunications` authorizes.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const only = params.get("only");
  const result = await loadCommunications({ contactId: isContactId(id) ? id : undefined, only: only === "groups" || only === "closedGroups" ? only : undefined });
  return NextResponse.json(
    { contacts: result.ok && !only ? result.data.contacts : null, groups: result.ok ? result.data.groups : null, pins: result.ok ? result.data.pins ?? null : null },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
