import { NextResponse } from "next/server";
import { isContactId } from "@/features/communications/model";
import { loadCommunications } from "@/features/communications/server";

/**
 * The contact list and groups again, only its opening part (`?scope=opening`), `?id=` (one contact),
 * `?only=groups`, or `?only=closedGroups`. `loadCommunications` authorizes: refused with 403, 503 when it cannot
 * be read, and empty while viewing another account (the page says so itself).
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const only = params.get("only");
  const result = await loadCommunications({ contactId: isContactId(id) ? id : undefined, only: only === "groups" || only === "closedGroups" ? only : undefined, opening: params.get("scope") === "opening" });
  const headers = { "Cache-Control": "private, no-store" };
  if (!result.ok && result.reason !== "viewOnly") return NextResponse.json({ error: result.reason }, { status: result.reason === "forbidden" ? 403 : 503, headers });
  return NextResponse.json(
    { contacts: result.ok && !only ? result.data.contacts : null, directory: result.ok ? result.data.directory ?? null : null, groups: result.ok ? result.data.groups : null, pins: result.ok ? result.data.pins ?? null : null },
    { headers },
  );
}
