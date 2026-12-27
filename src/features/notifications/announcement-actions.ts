"use server";

import { authorize } from "@/features/auth/session";
import { parseAnnouncement, type AnnouncementError, type AudienceCounts } from "./announcements";
import { loadAudienceCounts, sendAnnouncement } from "./announcements-server";
import { reportNotificationError } from "./server";

/** How many people each role holds, for the form (`announcements:send`, Admin). Null: not known now. */
export async function announcementAudience(): Promise<AudienceCounts | null> {
  const auth = await authorize("announcements:send");
  if (!auth.ok) return null;
  try {
    return await loadAudienceCounts(auth.user.id);
  } catch (error) {
    reportNotificationError("announcementAudience", error);
    return null;
  }
}

/** Sends a notification to everyone in the chosen roles (`announcements:send`, Admin). Refused while viewing another account. */
export async function announce(raw: unknown): Promise<{ ok: true; recipients: number } | { ok: false; error: AnnouncementError }> {
  const parsed = parseAnnouncement(raw);
  if (!parsed.ok) return parsed;
  const auth = await authorize("announcements:send");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const recipients = await sendAnnouncement(auth.user, parsed.value);
    return recipients > 0 ? { ok: true, recipients } : { ok: false, error: "nobody" };
  } catch (error) {
    reportNotificationError("announce", error);
    return { ok: false, error: "failed" };
  }
}
