"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isLocale, type Locale, defaultLocale } from "@/i18n/config";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { mapAuthError, validateEmail, validateNewPassword, type AuthErrorCode } from "./errors";
import { resolveAccountStatus } from "./accounts";
import { parseLoginIdentifier } from "../registration/model";
import bcrypt from "bcryptjs";
import { lookupLoginEmail, lookupPendingRequestHash } from "../registration/supabase";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordLoginFailure, recordLoginSuccess, recordLogout } from "./audit-events";
import { requestOrigin } from "./request-origin";
import { getRoleHomePath, loginPath, safeNextPath } from "./routes";
import { authorize, effectiveRoleOf, getCurrentUser } from "./session";

/** `email` is echoed back so the form keeps it after a failed attempt; passwords never are. */
export type AuthFormState = Readonly<{ error?: AuthErrorCode; status?: "sent"; email?: string }> | undefined;

const REMEMBER_ME_MAX_AGE = 400 * 24 * 60 * 60;

function readLocale(formData: FormData): Locale {
  const value = formData.get("locale");
  return typeof value === "string" && isLocale(value) ? value : defaultLocale;
}

function readString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

async function rememberChoice(persist: boolean) {
  const cookieStore = await cookies();
  const secure = process.env.NODE_ENV === "production";
  cookieStore.set(REMEMBER_ME_COOKIE, persist ? "1" : "0", {
    path: "/",
    sameSite: "lax",
    secure,
    // Readable by the browser client so token refreshes keep the same policy.
    httpOnly: false,
    ...(persist ? { maxAge: REMEMBER_ME_MAX_AGE } : {}),
  });
}

export async function signIn(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const locale = readLocale(formData);
  const email = readString(formData, "email").trim();
  const password = readString(formData, "password");
  const persist = formData.get("rememberMe") === "on";

  if (!email || !password) return { error: "missingFields", email };
  // The field accepts a username, an email address, or a mobile number.
  const identifier = parseLoginIdentifier(email);
  if (!identifier) return { error: "invalidCredentials", email };

  let destination: string;
  try {
    // Resolved to the account's Auth email on the server; unknown identifiers get the same error as a wrong password.
    const admin = createSupabaseAdminClient();
    const authEmail = await lookupLoginEmail(admin, identifier.identifier, identifier.phone);
    if (!authEmail) {
      // No account yet: an applicant with the right password learns the request is still under review.
      const pendingHash = await lookupPendingRequestHash(admin, identifier.identifier, identifier.phone);
      const awaiting = pendingHash !== null && (await bcrypt.compare(password, pendingHash));
      await recordLoginFailure(identifier.identifier, "unknown_account");
      return { error: awaiting ? "pendingApproval" : "invalidCredentials", email };
    }
    const supabase = await createSupabaseServerClient({ persistSession: persist });
    const { data, error } = await supabase.auth.signInWithPassword({ email: authEmail, password });
    if (error || !data.user) {
      const mapped = mapAuthError(error);
      await recordLoginFailure(identifier.identifier, mapped === "rateLimited" ? "rate_limited" : mapped === "invalidCredentials" ? "invalid_credentials" : "other");
      return { error: mapped, email };
    }

    const role = effectiveRoleOf(data.user);
    if (!role) {
      // Accounts without an approved role (including pending requests) get no session at all.
      const status = resolveAccountStatus(data.user.app_metadata);
      await supabase.auth.signOut({ scope: "local" });
      await recordLoginFailure(identifier.identifier, "account_inactive");
      return { error: status === "pending" ? "pendingApproval" : status === "invited" ? "setupRequired" : "noRole", email };
    }

    if (!(await recordLoginSuccess({ id: data.user.id, role }))) {
      await supabase.auth.signOut({ scope: "local" });
      return { error: "unavailable", email };
    }
    await rememberChoice(persist);
    destination = safeNextPath(formData.get("next")) ?? getRoleHomePath(locale, role);
  } catch {
    return { error: "unavailable", email };
  }

  // Role checks on the destination page decide what the user may actually open.
  redirect(destination);
}

export async function signOut(formData: FormData): Promise<void> {
  const locale = readLocale(formData);
  await recordLogout(await getCurrentUser().catch(() => null));
  try {
    // Clears the local session cookies even if revoking it at Supabase fails.
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Fall through: the user is still sent to login.
  }
  (await cookies()).delete(REMEMBER_ME_COOKIE);
  redirect(loginPath(locale, { status: "signedOut" }));
}

export async function requestPasswordReset(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const locale = readLocale(formData);
  const email = readString(formData, "email").trim();
  const emailError = validateEmail(email);
  if (emailError) return { error: emailError, email };

  const origin = await requestOrigin();
  if (!origin) return { error: "unavailable" };

  try {
    const supabase = await createSupabaseServerClient();
    // Supabase only honors redirect URLs on the project's allow list.
    // The locale in `next` is saved by /auth/confirm, which then opens the clean `/reset-password`.
    const redirectTo = `${origin}/auth/confirm?next=${encodeURIComponent(`/${locale}/reset-password`)}`;
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    // Do not reveal whether the address has an account.
    if (error && mapAuthError(error) === "rateLimited") return { error: "rateLimited" };
  } catch {
    return { error: "unavailable" };
  }
  return { status: "sent" };
}

export async function updatePassword(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const locale = readLocale(formData);
  const password = readString(formData, "password");
  const confirmation = readString(formData, "confirmPassword");

  const auth = await authorize();
  if (!auth.ok && auth.reason === "unauthenticated") return { error: "sessionExpired" };

  const validationError = validateNewPassword(password, confirmation);
  if (validationError) return { error: validationError };

  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) return { error: mapAuthError(error) };
    // Require a fresh sign-in with the new password.
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    return { error: "unavailable" };
  }
  redirect(loginPath(locale, { status: "passwordUpdated" }));
}
