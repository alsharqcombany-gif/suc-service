import { NextResponse } from "next/server";
import { saveAccountLocale } from "@/features/auth/locale-server";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/**
 * Saves the language of the signed-in person's own account: `{ locale }`. A route, not a server action: the page is
 * loaded again right after, and Firefox breaks the page on screen when that cuts off an action's answer.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ result: "failed" }, { status: 403, headers: noStore });
  const body = (await request.json().catch(() => null)) as { locale?: unknown } | null;
  return NextResponse.json({ result: await saveAccountLocale(body?.locale) }, { headers: noStore });
}
