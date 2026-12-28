import "server-only";
import type { CurrentUser } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { nextTourState, type TourState } from "./model";
import { isTourRole, tourSteps } from "./steps";

/** The browser keeps these in cookies with the session, so only the two short keys. */
async function store(accountId: string, tour: TourState): Promise<boolean> {
  // app_metadata keys are merged; the role and other keys are kept.
  const { error } = await createSupabaseAdminClient().auth.admin.updateUserById(accountId, { app_metadata: { tour } });
  if (error) console.error(JSON.stringify({ level: "error", source: "tour:save", code: error.code }));
  return !error;
}

/**
 * Saves how far the signed-in account's own tour is. false: it could not be stored (the page tries again). Not before
 * the details are saved: Auth rewrites `app_metadata` whole, so a report landing while the branch is being stored
 * there could undo it. Until then the device alone remembers the place.
 */
export async function saveTourProgress(user: CurrentUser, report: Readonly<{ step: string; done: boolean }>): Promise<boolean> {
  const next = user.profile ? nextTourState(user.tour, report) : null;
  return next ? store(user.id, next) : true;
}

/**
 * Called while the first-time details are being saved: from then on the account has details, so the tour's own record is
 * what says it is not over. A failure is only reported; saving the details never depends on the tour.
 */
export async function keepTourOpen(user: CurrentUser): Promise<void> {
  if (!isTourRole(user.role) || user.tour) return;
  await store(user.id, { status: "active", step: tourSteps(user.role)[0].id }).catch(() => false);
}
