import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { readGroupThread, readGroupThreadSince, readThread, readThreadSince } from "@/features/communications/thread";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/** The conversation with `contactId` (or the group `groupId`), or with `after` only what changed since that time. POST because showing it marks its messages read. */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("communications:manage");
  if (!auth.ok) return auth.response;
  const input = (await request.json().catch(() => null)) as { contactId?: unknown; groupId?: unknown; after?: unknown } | null;
  if (input?.groupId !== undefined) {
    const group = input.after === undefined ? await readGroupThread(input.groupId) : await readGroupThreadSince(auth.user.id, input.groupId, input.after);
    return NextResponse.json(group, { headers: noStore });
  }
  const result = input?.after === undefined ? await readThread(auth.user.id, input?.contactId) : await readThreadSince(auth.user.id, input.contactId, input.after);
  return NextResponse.json(result, { headers: noStore });
}
