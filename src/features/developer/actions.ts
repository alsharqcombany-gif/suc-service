"use server";

import { getSignedInUser } from "@/features/auth/session";
import { loadSystemHealth } from "./server";
import type { SystemHealth } from "./health";

/** Health snapshot for the Developer dashboard (polled). Only the real Developer account, never while viewing as someone. */
export async function fetchSystemHealth(): Promise<{ ok: true; health: SystemHealth } | { ok: false; error: "forbidden" }> {
  const user = await getSignedInUser().catch(() => null);
  if (!user || user.role !== "developer" || user.viewedBy) return { ok: false, error: "forbidden" };
  return { ok: true, health: await loadSystemHealth() };
}
