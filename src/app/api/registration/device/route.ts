import { NextResponse } from "next/server";
import { syncRegistrationDevice } from "@/features/registration/device-sync";
import { isSameOriginRequest } from "@/lib/http/same-origin";

const noStore = { "Cache-Control": "private, no-store" };

/**
 * The pending page's status check; signs an approved device in once. Public:
 * the httpOnly device cookie decides. A Route Handler, not a Server Action:
 * an action that sets cookies also streams the page again, and leaving the page
 * while that stream is open showed an error screen until the next page loaded.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  return NextResponse.json({ result: await syncRegistrationDevice() }, { headers: noStore });
}
