"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hearsDelay } from "@/features/delays/model";
import { getDelay, getExtension } from "@/features/delays/server";
import { isOwnFaultAlarm } from "@/features/faults/server";
import { delayItemId, parseFeedCursor, parseFeedId, type Feed, type FeedItem, type FeedParts } from "./model";
import { acknowledgeItem, canReadFeed, loadFeedFor, loadFeedPartsFor, markDirectRead, markStalledRead, reportNotificationError } from "./server";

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

/** Today's part of the Notifications page (polled by that page): every item since the Saudi day began. */
export async function fetchTodayFeed(): Promise<{ ok: true; data: FeedParts } | { ok: false; error: "forbidden" | "failed" }> {
  const auth = await authorizeFeed(true);
  if (!auth) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadFeedPartsFor(auth.user, { today: true }) };
  } catch (error) {
    reportNotificationError("today", error);
    return { ok: false, error: "failed" };
  }
}

/** The next Earlier page of the Notifications page, after `cursor` (keyset; see `loadFeedParts`). */
export async function fetchEarlierFeed(cursor: unknown): Promise<{ ok: true; items: FeedItem[]; hasMore: boolean } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const after = parseFeedCursor(cursor);
  if (!after) return { ok: false, error: "invalid" };
  const auth = await authorizeFeed(true);
  if (!auth) return { ok: false, error: "forbidden" };
  try {
    const { earlier } = await loadFeedPartsFor(auth.user, { today: false, earlier: { after } });
    return earlier ? { ok: true, items: earlier.items, hasMore: earlier.hasMore } : { ok: true, items: [], hasMore: false };
  } catch (error) {
    reportNotificationError("earlier", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * Marks one item read because the reader opened it. Reading never acknowledges a critical
 * alarm (user decision 2026-12-17): see `acknowledgeAlarm`.
 */
export async function markNotificationRead(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  return markOne(feedId);
}

/**
 * Acknowledges a critical item's alarm (level-3 delay, road incident, or critical fault report) the reader is shown:
 * its alarm stops and its pop-up goes, in every tab and device. Separate from read (user decision
 * 2026-12-17): it does not mark the item read, and never resolves or closes the delay itself.
 * Idempotent. Refused while viewing another account.
 */
export async function acknowledgeAlarm(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const ref = parseFeedId(feedId);
  if (!ref || (ref.source !== "delay" && ref.source !== "direct")) return { ok: false, error: "invalid" };
  const auth = await authorizeFeed();
  if (!auth) return { ok: false, error: "forbidden" };
  try {
    // A critical fault report (2026-12-22): the warning addressed to this reader.
    if (ref.source === "direct") {
      if (!(await isOwnFaultAlarm(auth.user.id, ref.id))) return { ok: false, error: "invalid" };
      await acknowledgeItem(auth.user.id, `n:${ref.id}`);
      return { ok: true };
    }
    const delay = await getDelay(ref.id);
    if (!delay || !(delay.responsibleId === auth.user.id || hearsDelay(auth.user.id, auth.user.role, delay))) return { ok: false, error: "invalid" };
    // Only the critical stage the reader is alarmed about: a level-3 delay or a road incident, at its current level.
    if (ref.key !== delayItemId(delay.id, delay.level) || !(delay.level === 3 || delay.kind === "road")) return { ok: false, error: "invalid" };
    await acknowledgeItem(auth.user.id, ref.key);
    return { ok: true };
  } catch (error) {
    reportNotificationError("acknowledge", error);
    return { ok: false, error: "failed" };
  }
}

async function markOne(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const ref = parseFeedId(feedId);
  // A support ticket is marked read by opening it (Technical Support page).
  if (!ref || ref.source === "ticket") return { ok: false, error: "invalid" };
  const auth = ref.source === "message" ? await authorize("communications:manage") : await authorizeFeed();
  if (!auth || !auth.ok) return { ok: false, error: "forbidden" };
  // Stalled tickets of other people are shown to the support desk only.
  if (ref.source === "support" && !hasPermission(auth.user.role, "support:manage")) return { ok: false, error: "forbidden" };
  // Trip starts are shown to the monitoring department only.
  if (ref.source === "trip" && !hasPermission(auth.user.role, "trips:start-alerts")) return { ok: false, error: "forbidden" };
  try {
    if (ref.source === "message") {
      // Same check as opening the conversation: the database verifies caller and contact.
      const client = await createSupabaseServerClient();
      // A group (its id is the item's): marked when the reader is a member; otherwise a contact.
      const group = await client.rpc("chat_group_mark_read", { p_group: ref.contactId });
      if (group.data === true) return { ok: true };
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
    const found = ref.source === "direct" ? await markDirectRead(auth.user.id, ref.id) : await markStalledRead(auth.user.id, ref.source, ref.id, ref.key, hasPermission(auth.user.role, "work:hold-decide"), travelerRolesFor(auth.user.role), hasPermission(auth.user.role, "appeals:decide"));
    return found ? { ok: true } : { ok: false, error: "invalid" };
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
 * so the red Support and Messages badges keep counting them. Used by the Notifications page and the header bell for
 * what they display. Marking read never acknowledges: a critical item keeps its
 * alarm until acknowledged (user decision 2026-12-17). Refused while viewing
 * another account (writes are refused there).
 */
export async function markNotificationsRead(feedIds: unknown): Promise<{ ok: true; marked: number } | { ok: false; error: "invalid" | "forbidden" }> {
  if (!Array.isArray(feedIds) || feedIds.length > MARK_MANY_LIMIT) return { ok: false, error: "invalid" };
  if (!(await authorizeFeed())) return { ok: false, error: "forbidden" };
  let marked = 0;
  for (const feedId of new Set(feedIds)) {
    const ref = parseFeedId(feedId);
    // Messages and tickets are marked read where they open, not here.
    if (!ref || ref.source === "ticket" || ref.source === "message") continue;
    const result = await markOne(feedId);
    if (result.ok) marked += 1;
  }
  return { ok: true, marked };
}
