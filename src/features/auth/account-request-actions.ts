"use server";

import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath, isLocale, type Locale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { validateAccountRequest } from "./accounts";
import type { AuthErrorCode } from "./errors";

export type AccountRequestState =
  | Readonly<{ error: AuthErrorCode; values: { fullName: string; email: string; requestedRole: string } }>
  | undefined;

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Creates a *pending* account for an access request. Public Supabase sign-ups
 * stay disabled: this server action is the only way to request an account.
 * The account has no role and therefore no access until Admin approves it by
 * setting `app_metadata.role`. Admin can never be requested.
 */
export async function requestAccount(_state: AccountRequestState, formData: FormData): Promise<AccountRequestState> {
  const localeValue = read(formData, "locale");
  const locale: Locale = isLocale(localeValue) ? localeValue : defaultLocale;
  const values = { fullName: read(formData, "fullName"), email: read(formData, "email"), requestedRole: read(formData, "requestedRole") };

  const result = validateAccountRequest({ ...values, password: read(formData, "password"), confirmPassword: read(formData, "confirmPassword") });
  if (!result.ok) return { error: result.error, values };
  const { fullName, email, requestedRole, password } = result.request;

  try {
    const admin = createSupabaseAdminClient();
    const { error } = await admin.auth.admin.createUser({
      email,
      password,
      // Not verified by email yet (no SMTP configured); Admin reviews every request before approval.
      email_confirm: true,
      user_metadata: { full_name: fullName },
      app_metadata: { status: "pending", requested_role: requestedRole, requested_at: new Date().toISOString() },
    });
    // An existing address gets the same response, so the form does not reveal which emails have accounts.
    if (error && error.code !== "email_exists") {
      if (error.code === "weak_password") return { error: "weakPassword", values };
      return { error: "unavailable", values };
    }
  } catch {
    return { error: "unavailable", values };
  }

  redirect(getLocalizedPath(locale, "register-pending"));
}
