"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hearsDelay } from "@/features/delays/model";
import { getDelay, getExtension } from "@/features/delays/server";
import { feedPulse, parseFeedId, type Feed, type FeedPulse } from "./model";
import { acknowledgeItem, canReadFeed, clearMessagesCounter, loadFeedFor, markDirectRead, markStalledRead, reportNotificationError } from "./server";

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

/**
 * Marks one item read because the reader opened it or marked it read on its
 * own: this also acknowledges it, which stops an urgent item's repeating alarm
 * (user decision 2026-12-15).
 */
export async function markNotificationRead(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  return markOne(feedId, true);
}

async function markOne(feedId: unknown, acknowledge: boolean): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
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
    if (!found) return { ok: false, error: "invalid" };
    if (acknowledge) await acknowledgeItem(auth.user.id, ref.source === "direct" ? `n:${ref.id}` : ref.key);
    return { ok: true };
  } catch (error) {
    reportNotificationError("markRead", error);
    return { ok: false, error: "failed" };
  }
}

/** At most this many items per call (the feed shows fewer). */
const MARK_MANY_LIMIT = 100;

/**
 * Marks the notifications shown on the opened Notifications page as read
 * (user requirement 2026-12-15). Each item goes through the same checks as
 * opening it one by one, so nothing the reader may not see can be marked.
 * Messages and support tickets are skipped: they are read where they open,
 * so the red Support badge keeps counting them (the Messages badge is cleared by
 * `clearMessagesBadge`). Marking read here does not acknowledge: an urgent item
 * keeps its alarm until opened or marked read on its own (user decision
 * 2026-12-15). Refused while viewing another account (writes are refused there).
 */
export async function markNotificationsRead(feedIds: unknown): Promise<{ ok: true; marked: number } | { ok: false; error: "invalid" | "forbidden" }> {
  if (!Array.isArray(feedIds) || feedIds.length > MARK_MANY_LIMIT) return { ok: false, error: "invalid" };
  if (!(await authorizeFeed())) return { ok: false, error: "forbidden" };
  let marked = 0;
  for (const feedId of new Set(feedIds)) {
    const ref = parseFeedId(feedId);
    // Messages and tickets are marked read where they open, not here.
    if (!ref || ref.source === "ticket" || ref.source === "message") continue;
    const result = await markOne(feedId, false);
    if (result.ok) marked += 1;
  }
  return { ok: true, marked };
}

/**
 * Clears the red Messages badge through the time the opened page was loaded
 * (`through`, ISO; never later than now). Opening the Notifications or the
 * Communications page calls it (v3 brief §6). It marks no message read: each
 * conversation stays unread until opened. Refused while viewing another account.
 */
export async function clearMessagesBadge(through: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const at = typeof through === "string" && through.length <= 40 ? Date.parse(through) : NaN;
  if (!Number.isFinite(at)) return { ok: false, error: "invalid" };
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    await clearMessagesCounter(auth.user.id, at);
    return { ok: true };
  } catch (error) {
    reportNotificationError("clearMessages", error);
    return { ok: false, error: "failed" };
  }
}
