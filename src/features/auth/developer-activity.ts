import "server-only";
import { headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";

/**
 * Records Developer activity in the audit log. Developer holds every
 * permission, so each authorization it passes (page views, server actions,
 * route handlers) and each sign-in is recorded.
 *
 * Never throws: a logging failure must not break technical support. Failures
 * are reported by the audit logger (`onFailure`, `health()`); if the logger is
 * not available at all (no durable store configured in production yet), a
 * structured error line is written instead. Logs carry the user id and the
 * permission or path only, never credentials or tokens.
 */
export async function recordDeveloperActivity(
  userId: string,
  activity: { kind: "authorization"; permission: string | null } | { kind: "table"; table: string } | { kind: "sign_in" },
): Promise<void> {
  try {
    const request = getAuditRequestContext(await headers());
    const actor = { type: "user", userId, role: "Developer" } as const;
    if (activity.kind === "sign_in") {
      await getAuditLogger().record({ action: "auth.login.succeeded", actor, outcome: "success", request });
      return;
    }
    await getAuditLogger().record({
      action: "security.privileged_access",
      actor,
      outcome: "success",
      metadata: activity.kind === "table" ? { table: activity.table } : { permission: activity.permission ?? "authenticated" },
      request,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        source: "developer-activity",
        message: "Developer activity could not be written to the audit log",
        userId,
        activity: activity.kind,
        errorName: error instanceof Error ? error.name : "unknown",
      }),
    );
  }
}
