import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { watchSystemLater } from "@/features/developer/events-server";
import { loadNavBadges, reportNavBadgeError } from "@/features/navigation/server";

const answer = (value: unknown) => NextResponse.json({ value }, { headers: { "Cache-Control": "private, no-store" } });

/**
 * Sidebar badge counts for the signed-in account (null when they failed). `?keys=onTheRoad`: only those.
 * Each count is checked against the session's role. Read-only, so also served while viewing another
 * account, for that account. A route, not a Server Action: see `../pulse/route.ts`.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(undefined, { readOnly: true });
  if (!auth.ok) return auth.response;
  // Every open page asks here, so the system is looked at while people work, not only while the Developer watches.
  watchSystemLater();
  const asked = new URL(request.url).searchParams.get("keys")?.split(",");
  try {
    return answer(await loadNavBadges(auth.user, asked ? new Set(asked) : null));
  } catch (error) {
    reportNavBadgeError("load", error);
    return answer(null);
  }
}
