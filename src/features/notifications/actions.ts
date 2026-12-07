"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { parseFeedId, type Feed } from "./model";
import { loadFeedFor, markDirectRead, markStalledRead, reportNotificationError } from "./server";

/** The signed-in reader's operational feed (Admin and Follow-up; polled by the notifications page). */
export async function fetchOperationalFeed(): Promise<{ ok: true; data: Feed } | { ok: false; error: "forbidden" | "failed" }> {
  const auth = await authorize("notifications:operational");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return { ok: true, data: await loadFeedFor(auth.user) };
  } catch (error) {
    reportNotificationError("feed", error);
    return { ok: false, error: "failed" };
  }
}

export async function markNotificationRead(feedId: unknown): Promise<{ ok: true } | { ok: false; error: "invalid" | "forbidden" | "failed" }> {
  const ref = parseFeedId(feedId);
  // A support ticket is marked read by opening it (Technical Support page).
  if (!ref || ref.source === "ticket") return { ok: false, error: "invalid" };
  const auth = await authorize(ref.source === "message" ? "communications:manage" : "notifications:operational");
  if (!auth.ok) return { ok: false, error: "forbidden" };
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
    const found = ref.source === "direct" ? await markDirectRead(auth.user.id, ref.id) : await markStalledRead(auth.user.id, ref.source, ref.id, ref.key);
    return found ? { ok: true } : { ok: false, error: "invalid" };
  } catch (error) {
    reportNotificationError("markRead", error);
    return { ok: false, error: "failed" };
  }
}
