"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { recordLoginSuccess } from "@/features/auth/audit-events";
import { rememberChoice } from "@/features/auth/remember-me";
import { loginPath } from "@/features/auth/routes";
import { effectiveRoleOf } from "@/features/auth/session";
import { defaultLocale, isLocale } from "@/i18n/config";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { deviceCookieOptions, deviceTokenHash, REGISTRATION_DEVICE_COOKIE } from "./device";
import { getRegistrationService, reportRegistrationError } from "./server";

/**
 * Server Actions for the applicant's device on the pending page. The only
 * input is the httpOnly device cookie; nothing the page sends is trusted.
 */

/** `retry`: the status could not be read (try again later). `failed`: the approval was used but signing in failed (use the password). */
export type DeviceSyncResult = "pending" | "signedIn" | "rejected" | "none" | "retry" | "failed";

async function deviceToken(): Promise<string | undefined> {
  return (await cookies()).get(REGISTRATION_DEVICE_COOKIE)?.value;
}

async function forgetDevice() {
  (await cookies()).delete(REGISTRATION_DEVICE_COOKIE);
}

/**
 * Signs the approved account in on this device, once. Uses Supabase Auth
 * itself: a magic-link token is generated on the server (no email is sent,
 * the token never leaves the server) and verified at once with the normal
 * session client, which writes the usual session cookies. Session-only
 * cookies, as for a sign-in without "Remember me".
 */
async function signInApprovedAccount(userId: string): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  const { data: found, error: findError } = await admin.auth.admin.getUserById(userId);
  const user = found?.user;
  if (findError || !user?.email) return false;
  const role = effectiveRoleOf(user);
  // Approval always assigns a business role; anything else is never signed in.
  if (!role || role === "admin" || role === "developer") return false;

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email: user.email });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash) return false;

  const supabase = await createSupabaseServerClient({ persistSession: false });
  const { data: verified, error: verifyError } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
  if (verifyError || verified.user?.id !== userId) {
    await supabase.auth.signOut({ scope: "local" });
    return false;
  }
  if (!(await recordLoginSuccess({ id: userId, role }))) {
    await supabase.auth.signOut({ scope: "local" });
    return false;
  }
  await rememberChoice(false);
  return true;
}

/**
 * Checks this device's registration and acts on it:
 * pending → renews the device cookie; approved → signs in once and forgets the
 * device; rejected → reported (dismissed with `dismissRegistrationNotice`);
 * unknown, expired, or already used → forgets the device.
 */
export async function syncRegistrationDevice(): Promise<DeviceSyncResult> {
  const token = await deviceToken();
  const hash = deviceTokenHash(token);
  if (!token || !hash) {
    await forgetDevice();
    return "none";
  }

  const service = getRegistrationService();
  let status;
  try {
    status = await service.deviceStatus(hash);
  } catch (error) {
    reportRegistrationError("deviceStatus", error);
    return "retry";
  }

  if (status === "pending") {
    (await cookies()).set(REGISTRATION_DEVICE_COOKIE, token, deviceCookieOptions(process.env.NODE_ENV === "production"));
    return "pending";
  }
  if (status === "rejected") return "rejected";
  if (status === "none") {
    await forgetDevice();
    return "none";
  }

  // Approved: the conditional update makes the sign-in single use, even across tabs.
  let userId: string | null;
  try {
    userId = await service.consumeApproval(hash);
  } catch (error) {
    reportRegistrationError("consumeApproval", error);
    return "retry";
  }
  if (!userId) {
    // Another tab on this device may have just used it.
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.getUser();
    await forgetDevice();
    return data.user ? "signedIn" : "none";
  }

  // The approval is used up whatever happens next; on failure the applicant signs in with their password.
  await forgetDevice();
  try {
    return (await signInApprovedAccount(userId)) ? "signedIn" : "failed";
  } catch (error) {
    reportRegistrationError("autoSignIn", error);
    return "failed";
  }
}

/** Leaves the pending page after a rejection (or an unknown request): forgets the device and opens sign-in. */
export async function dismissRegistrationNotice(formData: FormData): Promise<void> {
  const value = formData.get("locale");
  const locale = typeof value === "string" && isLocale(value) ? value : defaultLocale;
  const hash = deviceTokenHash(await deviceToken());
  if (hash) {
    try {
      await getRegistrationService().acknowledgeRejection(hash);
    } catch (error) {
      reportRegistrationError("acknowledgeRejection", error);
    }
  }
  await forgetDevice();
  redirect(loginPath(locale));
}
