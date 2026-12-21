import { NextResponse } from "next/server";
import { isContactId } from "@/features/communications/model";
import { loadCommunications } from "@/features/communications/server";

/** The contact list again, or only `?id=` (null when it cannot be read). `loadCommunications` authorizes. */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id");
  const result = await loadCommunications(isContactId(id) ? id : undefined);
  return NextResponse.json({ contacts: result.ok ? result.data.contacts : null }, { headers: { "Cache-Control": "private, no-store" } });
}
