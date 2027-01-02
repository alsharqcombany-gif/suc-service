import "server-only";
import { effectiveRoleOf } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { approvalsFrom, type ApprovalAccount, type TermsApprovals } from "./approvals";
import { forgetPending } from "./pending";

/** Agreements to the terms (user request 2026-12-30; migration 20261230235500). */

export class TermsStoreError extends Error {
  constructor(operation: string, readonly code: string | undefined) {
    super(`terms ${operation} failed (${code ?? "unknown"})`);
    this.name = "TermsStoreError";
  }
}

export function reportTermsError(operation: string, error: unknown): void {
  console.error(JSON.stringify({ level: "error", source: "terms", operation, errorName: error instanceof Error ? error.name : "unknown", code: error instanceof TermsStoreError ? error.code : undefined }));
}

/** Stores the agreement of this account with the database's time. False: that version is no longer the current one, and nothing was stored. */
export async function acceptTerms(userId: string, version: string): Promise<boolean> {
  const { data, error } = await createSupabaseAdminClient().rpc("terms_accept", { p_user: userId, p_version: version });
  if (error) throw new TermsStoreError("accept", error.code);
  if (data === null) return false;
  forgetPending(userId);
  return true;
}

/** Who has agreed to the current terms and who has not. The caller authorizes `support:manage` (Developer). */
export async function loadTermsApprovals(): Promise<TermsApprovals> {
  const { data, error } = await createSupabaseAdminClient().rpc("terms_overview");
  if (error) throw new TermsStoreError("overview", error.code);
  const { version, scope, asked, accounts } = data as { version: string; scope: TermsApprovals["scope"]; asked: number; accounts: ApprovalAccount[] };
  return { version, scope, asked, ...approvalsFrom(accounts, effectiveRoleOf) };
}
