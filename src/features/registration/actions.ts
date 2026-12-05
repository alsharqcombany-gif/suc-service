"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthErrorCode } from "@/features/auth/errors";
import { authorize } from "@/features/auth/session";
import { defaultLocale, getLocalizedPath, isLocale, type Locale } from "@/i18n/config";
import { parseRegistrationDecision, type RegistrationReviewError } from "./model";
import { clientIp, getRegistrationService } from "./server";

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function readLocale(formData: FormData): Locale {
  const value = read(formData, "locale");
  return isLocale(value) ? value : defaultLocale;
}

/* ---------- Public: submit a registration request ---------- */

/** Passwords are never echoed back. */
export type RegistrationFormState =
  | Readonly<{ error: AuthErrorCode; values: { fullName: string; contact: string; requestedRole: string } }>
  | undefined;

/**
 * Stores the request for Admin review (password as a bcrypt hash only). No
 * account exists until the Admin approves it.
 */
export async function submitRegistrationRequest(_state: RegistrationFormState, formData: FormData): Promise<RegistrationFormState> {
  const locale = readLocale(formData);
  const values = { fullName: read(formData, "fullName"), contact: read(formData, "contact"), requestedRole: read(formData, "requestedRole") };

  let result;
  try {
    result = await getRegistrationService().submit(
      { ...values, password: read(formData, "password"), confirmPassword: read(formData, "confirmPassword"), locale },
      { ip: await clientIp() },
    );
  } catch {
    return { error: "unavailable", values };
  }
  if (!result.ok) return { error: result.error, values };
  const pending = getLocalizedPath(locale, "register-pending");
  // The assigned employee ID is shown on the next page so the applicant can sign in with it once approved.
  redirect(result.username ? `${pending}?id=${encodeURIComponent(result.username)}` : pending);
}

/* ---------- Admin: approve or reject ---------- */

export type RegistrationReviewState = Readonly<{ error?: RegistrationReviewError; done?: "approved" | "rejected" }> | undefined;

/**
 * Only `accounts:review` (Admin; Developer for support) may decide. The check
 * runs here on every call. The role assigned is the one the reviewer chose,
 * validated against the requestable roles; the applicant's request is ignored.
 */
export async function reviewRegistrationRequest(_state: RegistrationReviewState, formData: FormData): Promise<RegistrationReviewState> {
  const auth = await authorize("accounts:review");
  if (!auth.ok) return { error: "forbidden" };

  const decision = parseRegistrationDecision({ requestId: read(formData, "requestId"), action: read(formData, "action"), role: read(formData, "role") });
  if ("error" in decision) return { error: decision.error };

  let result;
  try {
    result = await getRegistrationService().review(decision, { id: auth.user.id, role: auth.user.role });
  } catch {
    return { error: "failed" };
  }
  if (!result.ok) return { error: result.error };

  const locale = readLocale(formData);
  revalidatePath(`/${locale}/notifications`);
  revalidatePath(`/${locale}/roles/admin`);
  return { done: result.outcome };
}
