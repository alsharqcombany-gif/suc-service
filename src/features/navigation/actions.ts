"use server";

import { authorize } from "@/features/auth/session";
import type { NavBadges } from "./model";
import { loadNavBadges, reportNavBadgeError } from "./server";

/**
 * Sidebar badge counts for the signed-in account (polled while a page is
 * visible). One request for every badge of the role; each count is checked
 * against the session's role on the server and fails on its own. Read-only:
 * also served while viewing another account, for that account. Never throws.
 */
export async function fetchNavBadges(): Promise<NavBadges | null> {
  const auth = await authorize(undefined, { readOnly: true });
  if (!auth.ok) return null;
  try {
    return await loadNavBadges(auth.user);
  } catch (error) {
    reportNavBadgeError("load", error);
    return null;
  }
}
