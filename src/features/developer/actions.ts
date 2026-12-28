"use server";

import { getSignedInUser } from "@/features/auth/session";
import { markSystemEventsSeen, recordHealthLater } from "./events-server";
import { loadSystemHealth } from "./server";
import type { SystemHealth } from "./health";
import type { DeveloperWaiting } from "./waiting";
import { loadDeveloperWaiting } from "./waiting-server";

/** Health snapshot for the Developer dashboard (polled; `fresh` when the person asks for a check). Only the real Developer account, never while viewing as someone. */
export async function fetchSystemHealth(fresh?: boolean): Promise<{ ok: true; health: SystemHealth } | { ok: false; error: "forbidden" }> {
  const user = await getSignedInUser().catch(() => null);
  if (!user || user.role !== "developer" || user.viewedBy) return { ok: false, error: "forbidden" };
  const health = await loadSystemHealth(fresh === true);
  recordHealthLater(health);
  return { ok: true, health };
}

/** What waits for the Developer, for the overview's card (polled). Null for anyone else, and while viewing as someone. */
export async function fetchDeveloperWaiting(): Promise<DeveloperWaiting | null> {
  const user = await getSignedInUser().catch(() => null);
  if (!user || user.role !== "developer" || user.viewedBy) return null;
  return loadDeveloperWaiting(user);
}

/** The Developer has read the notifications up to `through`. False when it could not be kept: they stay new. */
export async function readSystemEvents(through: string): Promise<boolean> {
  const user = await getSignedInUser().catch(() => null);
  if (!user || user.role !== "developer" || user.viewedBy || typeof through !== "string" || Number.isNaN(Date.parse(through))) return false;
  return markSystemEventsSeen(through).then(() => true, () => false);
}
