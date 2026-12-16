"use server";

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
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
import { rememberChoice } from "./remember-me";
import { requestOrigin } from "./request-origin";
import { getRoleHomePath, loginPath, safeNextPath } from "./routes";
import { authorize, effectiveRoleOf, getSignedInUser } from "./session";
import { VIEW_AS_COOKIE } from "../view-as/model";

/** `email` is echoed back so the form keeps it after a failed attempt; passwords never are. */
export type AuthFormState = Readonly<{ error?: AuthErrorCode; status?: "sent"; email?: string }> | undefined;

function readLocale(formData: FormData): Locale {
  const value = formData.get("locale");
  return typeof value === "string" && isLocale(value) ? value : defaultLocale;
}

function readString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * Per-account sign-in throttle (production audit v4, 2026-12-16). Every sign-in reaches Supabase Auth
 * from this server's address, so Auth's per-IP limit is shared by all users: one attacker guessing
 * passwords could exhaust it and lock everyone out, and nothing capped guesses against one account.
 * Attempts are counted per identifier (hashed, never stored in clear) before Auth is called.
 * Fails open when the counter is unavailable: Auth still applies its own limits.
 */
const LOGIN_ATTEMPT_LIMIT = 10;
const LOGIN_WINDOW_SECONDS = 15 * 60;

/**
 * Login throttle: LOGIN_ATTEMPT_LIMIT tries per LOGIN_WINDOW_SECONDS for each
 * key. Keys are hashed. Fails closed: when the counter cannot be checked the
 * attempt is refused (the caller reports "unavailable"), never let through.
 */
class LoginThrottleUnavailable extends Error {}

async function loginAttemptAllowed(admin: SupabaseClient, key: string): Promise<boolean> {
  const bucket = createHash("sha256").update(`login:${key.trim().toLowerCase()}`).digest("hex");
  const { data, error } = await admin.rpc("registration_rate_limit_hit", { p_bucket: bucket, p_limit: LOGIN_ATTEMPT_LIMIT, p_window_seconds: LOGIN_WINDOW_SECONDS });
  if (error || typeof data !== "boolean") {
    console.error("[auth] login throttle unavailable", error?.code ?? "unexpected-result");
    throw new LoginThrottleUnavailable();
  }
  return data;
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
    // One counter per typed identifier (a phone in any format counts as its E.164 form) ...
    if (!(await loginAttemptAllowed(admin, identifier.phone ?? identifier.identifier))) {
      await recordLoginFailure(identifier.identifier, "rate_limited");
      return { error: "rateLimited", email };
    }
    const authEmail = await lookupLoginEmail(admin, identifier.identifier, identifier.phone);
    // ... and one per account, so its username, email and phone share a single allowance.
    if (authEmail && !(await loginAttemptAllowed(admin, `account:${authEmail}`))) {
      await recordLoginFailure(identifier.identifier, "rate_limited");
      return { error: "rateLimited", email };
    }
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
  // The real account signs out, never a viewed one; any view ends with the session.
  await recordLogout(await getSignedInUser().catch(() => null));
  (await cookies()).delete(VIEW_AS_COOKIE);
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
