"use server";

import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { navCardCounts } from "./dashboard";
import { listCards, reportMaintenanceError } from "./server";

/**
 * Supervisor sidebar counters; null for a counter that is not allowed or could
 * not be loaded. Unread messages and notifications come from the notifications
 * pulse every role's sidebar polls (`fetchNotificationPulse`).
 */
export type SupervisorNavCounts = Readonly<{
  openCards: number | null;
  lateWorkshops: number | null;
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

  const cards = hasPermission(user.role, "maintenance:manage")
    ? await listCards(createSupabaseAdminClient(), actor).then((list) => navCardCounts(list, Date.now()), (error: unknown) => { reportMaintenanceError("navCounts", error); return null; })
    : null;
  return { openCards: cards?.openCards ?? null, lateWorkshops: cards?.lateWorkshops ?? null };
}
