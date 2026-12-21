import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { FEED_SOURCES, feedPulse, type FeedSource } from "@/features/notifications/model";
import { canReadFeed, loadFeedFor, reportNotificationError } from "@/features/notifications/server";

const answer = (value: unknown) => NextResponse.json({ value }, { headers: { "Cache-Control": "private, no-store" } });

/**
 * The reader's unread counts and alert ids, for the sidebar, the header bell and the alert sound; null when
 * the account has no feed or it failed. `?sources=message,trip`: only those, after a change that touches no
 * other. A route rather than a Server Action: a tab runs its actions one at a time, so this background read
 * would hold back what the user is sending.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(undefined, { readOnly: true });
  if (!auth.ok) return auth.response;
  if (!canReadFeed(auth.user.role)) return answer(null);
  const asked = new URL(request.url).searchParams.get("sources")?.split(",");
  const only: FeedSource[] | null = asked ? FEED_SOURCES.filter((source) => asked.includes(source)) : null;
  try {
    return answer(feedPulse((await loadFeedFor(auth.user, only ? new Set(only) : undefined)).items));
  } catch (error) {
    reportNotificationError("pulse", error);
    return answer(null);
  }
}
