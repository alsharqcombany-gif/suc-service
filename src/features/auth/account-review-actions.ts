"use server";

import { revalidatePath } from "next/cache";
import { defaultLocale, isLocale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { approvedAppMetadata, parseReviewDecision, resolveAccountStatus, type ReviewError } from "./accounts";
import { authorize } from "./session";

export type ReviewState = Readonly<{ error?: ReviewError; done?: "approved" | "rejected" }> | undefined;

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Approve or reject a pending account request. Only the Admin (`accounts:review`)
 * may call this; the check runs here on every call, whatever the UI shows.
 * - Only accounts that are still pending can be changed, so active users and
 *   the Admin account itself are never affected, and a double click is harmless.
 * - Approval can assign only a non-Admin role (there is exactly one Admin).
 * - Rejection deletes the pending account, so the person can request again.
 */
export async function reviewAccount(_state: ReviewState, formData: FormData): Promise<ReviewState> {
  const auth = await authorize("accounts:review");
  if (!auth.ok) return { error: "forbidden" };

  const decision = parseReviewDecision({ userId: read(formData, "userId"), action: read(formData, "action"), role: read(formData, "role") });
  if ("error" in decision) return { error: decision.error };

  const localeValue = read(formData, "locale");
  const locale = isLocale(localeValue) ? localeValue : defaultLocale;

  try {
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.auth.admin.getUserById(decision.userId);
    if (error || !data.user || resolveAccountStatus(data.user.app_metadata) !== "pending") return { error: "notPending" };

    if (decision.action === "approve") {
      const { error: updateError } = await admin.auth.admin.updateUserById(decision.userId, {
        app_metadata: approvedAppMetadata(decision.role, auth.user.id, new Date()),
      });
      if (updateError) return { error: "failed" };
    } else {
      const { error: deleteError } = await admin.auth.admin.deleteUser(decision.userId);
      if (deleteError) return { error: "failed" };
    }
  } catch {
    return { error: "failed" };
  }

  revalidatePath(`/${locale}/roles/admin`);
  revalidatePath(`/${locale}/notifications`);
  return { done: decision.action === "approve" ? "approved" : "rejected" };
}
