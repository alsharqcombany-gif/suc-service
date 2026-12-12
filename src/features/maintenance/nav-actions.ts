"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { canReadFeed, loadFeedFor, reportNotificationError } from "@/features/notifications/server";
import { navCardCounts } from "./dashboard";
import { listCards, reportMaintenanceError } from "./server";

/** Supervisor sidebar counters; null for a counter that is not allowed or could not be loaded. */
export type SupervisorNavCounts = Readonly<{
  openCards: number | null;
  lateWorkshops: number | null;
  unreadMessages: number | null;
  unreadNotifications: number | null;
}>;

/**
 * Counters for the Maintenance Supervisor sidebar (polled while the page is
 * visible). Every source is scoped to the signed-in account on the server and
 * fails independently.
 */
export async function fetchSupervisorNavCounts(): Promise<SupervisorNavCounts | null> {
  const auth = await authorize("dashboard:supervisor", { readOnly: true });
  if (!auth.ok) return null;
  const { user } = auth;
  const actor = { id: user.id, unrestricted: user.role === "developer" };

  const [cards, feed] = await Promise.all([
    hasPermission(user.role, "maintenance:manage")
      ? listCards(createSupabaseAdminClient(), actor).then((list) => navCardCounts(list, Date.now()), (error: unknown) => { reportMaintenanceError("navCounts", error); return null; })
      : Promise.resolve(null),
    canReadFeed(user.role)
      ? loadFeedFor(user).catch((error: unknown) => { reportNotificationError("navCounts", error); return null; })
      : Promise.resolve(null),
  ]);

  const unread = feed?.items.filter((item) => !item.read) ?? null;
  return {
    openCards: cards?.openCards ?? null,
    lateWorkshops: cards?.lateWorkshops ?? null,
    unreadMessages: unread ? unread.reduce((sum, item) => sum + (item.source === "message" ? item.unreadCount : 0), 0) : null,
    unreadNotifications: unread ? unread.filter((item) => item.source !== "message").length : null,
  };
}
