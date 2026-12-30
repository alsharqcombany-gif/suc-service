"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { AuthErrorCode } from "@/features/auth/errors";
import { rememberedLogin, rememberLogin } from "@/features/auth/remember-me";
import { authorize } from "@/features/auth/session";
import { loadControls } from "@/features/controls/server";
import { defaultLocale, getLocalizedPath, isLocale, type Locale } from "@/i18n/config";
import { parseRegistrationDecision, type RegistrationReviewError } from "./model";
import { deviceCookieOptions, deviceTokenHash, newDeviceToken, REGISTRATION_DEVICE_COOKIE } from "./device";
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
  | Readonly<{ error: AuthErrorCode; values: { fullName: string; contact: string; requestedRole: string; terms: string } }>
  | undefined;

/**
 * Stores the request for Admin review (password as a bcrypt hash only). No
 * account exists until the Admin approves it.
 */
export async function submitRegistrationRequest(_state: RegistrationFormState, formData: FormData): Promise<RegistrationFormState> {
  const locale = readLocale(formData);
  const values = { fullName: read(formData, "fullName"), contact: read(formData, "contact"), requestedRole: read(formData, "requestedRole"), terms: read(formData, "terms") };

  if (!(await loadControls()).registration) return { error: "registrationClosed", values };

  // This browser's link to the request (only its hash is stored); see `device.ts`.
  const deviceToken = newDeviceToken();
  let result;
  try {
    result = await getRegistrationService().submit(
      { ...values, password: read(formData, "password"), confirmPassword: read(formData, "confirmPassword"), locale },
      { ip: await clientIp() },
      { tokenHash: deviceTokenHash(deviceToken) },
    );
  } catch {
    return { error: "unavailable", values };
  }
  if (!result.ok) return { error: result.error, values };
  // Only a stored request is remembered. A contact that already has an account or
  // request gets the same page but no device link, so the response reveals nothing
  // and the account owner is not kept away from sign-in.
  if (result.username) {
    (await cookies()).set(REGISTRATION_DEVICE_COOKIE, deviceToken, deviceCookieOptions(process.env.NODE_ENV === "production"));
    // Many forget the password minutes after choosing it (user decision 2026-12-26), so this device keeps it for the
    // sign-in page; a device that already remembers someone (a colleague's) keeps that person.
    if (!(await rememberedLogin())) await rememberLogin(values.contact, true, read(formData, "password"));
  }
  const pending = getLocalizedPath(locale, "register-pending");
  // The assigned employee ID is never shown to the applicant (user decision 2026-12-08); they sign in with their email or mobile number.
  redirect(pending);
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
  revalidatePath(`/${locale}/developer/users`);
  revalidatePath(`/${locale}`);
  return { done: result.outcome };
}
