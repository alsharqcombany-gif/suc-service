import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { sendGroupMessage, sendText } from "@/features/communications/thread";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/** Sends the text `body` to `contactId` (or the group `groupId`), answering `replyTo` if given. Files go through `../messages`. */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403, headers: noStore });
  const auth = await authorizeRequest("communications:manage");
  if (!auth.ok) return auth.response;
  const input = (await request.json().catch(() => null)) as { contactId?: unknown; groupId?: unknown; body?: unknown; replyTo?: unknown } | null;
  if (input?.groupId !== undefined) return NextResponse.json(await sendGroupMessage(input.groupId, input.body, input.replyTo ?? null), { headers: noStore });
  return NextResponse.json(await sendText(auth.user.id, input?.contactId, input?.body, input?.replyTo ?? null), { headers: noStore });
}
