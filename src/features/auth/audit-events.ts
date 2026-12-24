import "server-only";
import { headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { ROLE_BY_KEY, type SystemRoleKey } from "@/lib/roles";
import type { CurrentUser } from "./session";

function reportAuditFailure(action: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: "authentication-audit",
    action,
    errorName: error instanceof Error ? error.name : "unknown",
  }));
}

/** Writes a durable login event; successful login is denied if it cannot be recorded. */
export async function recordLoginSuccess(user: { id: string; role: SystemRoleKey }): Promise<boolean> {
  try {
    const request = getAuditRequestContext(await headers());
    const result = await getAuditLogger().record({
      action: "auth.login.succeeded",
      actor: { type: "user", userId: user.id, role: ROLE_BY_KEY[user.role] },
      outcome: "success",
      request,
    });
    return result.status !== "failed" || process.env.NODE_ENV !== "production";
  } catch (error) {
    reportAuditFailure("auth.login.succeeded", error);
    return process.env.NODE_ENV !== "production";
  }
}

/** Failed attempts store only a keyed fingerprint of the entered login identifier. */
export async function recordLoginFailure(identifier: string, failureReason: "invalid_credentials" | "unknown_account" | "account_inactive" | "rate_limited" | "other") {
  try {
    const request = getAuditRequestContext(await headers());
    await getAuditLogger().record({
      action: "auth.login.failed",
      actor: { type: "anonymous", attemptedIdentifier: identifier },
      outcome: "failure",
      failureReason,
      request,
    });
  } catch (error) {
    reportAuditFailure("auth.login.failed", error);
  }
}

export async function recordLogout(user: CurrentUser | null) {
  if (!user?.role) return;
  try {
    const request = getAuditRequestContext(await headers());
    await getAuditLogger().record({
      action: "auth.logout",
      actor: { type: "user", userId: user.id, role: ROLE_BY_KEY[user.role] },
      outcome: "success",
      request,
    });
  } catch (error) {
    reportAuditFailure("auth.logout", error);
  }
}

/** "Forgot password" by email: the request (only a fingerprint of the address), and the new password once it is set. */
export async function recordPasswordReset(event: { step: "requested"; email: string } | { step: "completed"; userId: string }) {
  const action = event.step === "requested" ? "auth.password.reset_requested" : "auth.password.reset_completed";
  try {
    const request = getAuditRequestContext(await headers());
    await getAuditLogger().record({
      action,
      actor: event.step === "requested" ? { type: "anonymous", attemptedIdentifier: event.email } : { type: "system", component: "password-reset" },
      outcome: "success",
      request,
      metadata: { method: "email_link" },
      ...(event.step === "completed" ? { entity: { type: "user", id: event.userId } } : {}),
    });
  } catch (error) {
    reportAuditFailure(action, error);
  }
}
