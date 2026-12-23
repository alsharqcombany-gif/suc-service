"use server";

import { cookies, headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { hasPermission } from "@/features/auth/permissions";
import { getSignedInUser, isViewTabRequest } from "@/features/auth/session";
import { ROLE_BY_KEY } from "@/lib/roles";
import { encodeViewAs, isAccountId, VIEW_AS_COOKIE, VIEW_AS_MAX_AGE_SECONDS, withViewPrefix } from "./model";
import { loadViewAsTarget, reportViewAsError } from "./server";

export type StartViewAsResult = { ok: true; url: string } | { ok: false; error: "forbidden" | "notFound" | "failed" };

/**
 * Starts viewing another account (view only). The caller opens the returned
 * address (the view tab); the caller's own tab stays its own.
 * Checks the real signed-in account's `accounts:view-as` and re-reads the
 * target from Auth; the start is audited before the view begins (fail closed).
 */
export async function startViewAs(targetId: unknown): Promise<StartViewAsResult> {
  const actor = await getSignedInUser().catch(() => null);
  if (!actor?.role || !hasPermission(actor.role, "accounts:view-as")) return { ok: false, error: "forbidden" };
  // Started from the viewer's own tab, never from a view tab. A new view replaces the previous one.
  if (await isViewTabRequest()) return { ok: false, error: "forbidden" };
  if (!isAccountId(targetId) || targetId.toLowerCase() === actor.id.toLowerCase()) return { ok: false, error: "notFound" };

  const now = Date.now();
  const target = await loadViewAsTarget(targetId, now).catch((error: unknown) => { reportViewAsError("target", error); return null; });
  if (!target) return { ok: false, error: "notFound" };

  try {
    await getAuditLogger().record({
      action: "security.view_as_started",
      actor: { type: "user", userId: actor.id, role: ROLE_BY_KEY[actor.role] },
      outcome: "success",
      entity: { type: "user", id: target.id },
      metadata: { viewedRole: target.role },
      request: getAuditRequestContext(await headers()),
    });
  } catch (error) {
    reportViewAsError("audit", error);
    return { ok: false, error: "failed" };
  }

  (await cookies()).set(VIEW_AS_COOKIE, encodeViewAs({ actorId: actor.id, targetId: target.id, role: target.role, expiresAt: now + VIEW_AS_MAX_AGE_SECONDS * 1000 }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: VIEW_AS_MAX_AGE_SECONDS,
  });
  return { ok: true, url: withViewPrefix("/") };
}
