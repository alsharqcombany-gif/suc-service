"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hearsDelay } from "@/features/delays/model";
import { getDelay, getExtension } from "@/features/delays/server";
import { feedPulse, parseFeedId, type Feed, type FeedPulse } from "./model";
import { canReadFeed, loadFeedFor, markDirectRead, markStalledRead, reportNotificationError } from "./server";

/** Signed in with an operational (Admin, Follow-up) or own (Supervisor) notifications feed. */
async function authorizeFeed(readOnly = false) {
  const auth = await authorize(undefined, { readOnly });
  return auth.ok && canReadFeed(auth.user.role) ? auth : null;
}

/** The signed-in reader's feed (every role with a notifications page; polled by that page). */
export async function fetchOperationalFeed(): Promise<{ ok: true; data: Feed } | { ok: false; error: "forbidden" | "failed" }> {
  const auth = await authorizeFeed(true);
  if (!auth) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadFeedFor(auth.user) };
  } catch (error) {
    reportNotificationError("feed", error);
    return { ok: false, error: "failed" };
  }
}

/** Unread counts and ids for the sidebar badge and the alert sound (polled on every page); null when not allowed or failed. */
export async function fetchNotificationPulse(): Promise<FeedPulse | null> {
  const auth = await authorizeFeed(true);
  if (!auth) return null;
  try {
    return feedPulse((await loadFeedFor(auth.user)).items);
  } catch (error) {
    reportNotificationError("pulse", error);
    return null;
  }
}

export async function markNotificationRead(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const ref = parseFeedId(feedId);
  // A support ticket is marked read by opening it (Technical Support page).
  if (!ref || ref.source === "ticket") return { ok: false, error: "invalid" };
  const auth = ref.source === "message" ? await authorize("communications:manage") : await authorizeFeed();
  if (!auth || !auth.ok) return { ok: false, error: "forbidden" };
  // Stalled tickets of other people are shown to the support desk only.
  if (ref.source === "support" && !hasPermission(auth.user.role, "support:manage")) return { ok: false, error: "forbidden" };
  try {
    if (ref.source === "message") {
      // Same check as opening the conversation: the database verifies caller and contact.
      const client = await createSupabaseServerClient();
      const { error } = await client.rpc("admin_communication_mark_read", { p_contact: ref.contactId });
      if (error) return error.code === "42501" ? { ok: false, error: "forbidden" } : (reportNotificationError("markMessage", error), { ok: false, error: "failed" });
      return { ok: true };
    }
    // Only delays and extension requests the reader is shown can be marked read.
    if (ref.source === "delay") {
      const delay = await getDelay(ref.id);
      if (!delay || !(delay.responsibleId === auth.user.id || hearsDelay(auth.user.id, auth.user.role, delay))) return { ok: false, error: "invalid" };
    }
    if (ref.source === "extension") {
      const request = await getExtension(ref.id);
      const decides = hasPermission(auth.user.role, "maintenance:extension-decide");
      if (!request || !(request.requestedBy === auth.user.id || decides)) return { ok: false, error: "invalid" };
    }
    const found = ref.source === "direct" ? await markDirectRead(auth.user.id, ref.id) : await markStalledRead(auth.user.id, ref.source, ref.id, ref.key);
    return found ? { ok: true } : { ok: false, error: "invalid" };
  } catch (error) {
    reportNotificationError("markRead", error);
    return { ok: false, error: "failed" };
  }
}
