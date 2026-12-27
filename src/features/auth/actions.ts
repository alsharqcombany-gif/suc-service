"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isLocale, type Locale, defaultLocale } from "@/i18n/config";
import type { User } from "@supabase/supabase-js";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, LOCALE_PICKED_COOKIE } from "./clean-routes";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { mapAuthError, validateNewPassword, type AuthErrorCode } from "./errors";
import { resolveAccountStatus } from "./accounts";
import { parseLoginIdentifier } from "../registration/model";
import bcrypt from "bcryptjs";
import { lookupLoginEmail, lookupPendingRequestHash } from "../registration/supabase";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { recordLoginFailure, recordLoginSuccess, recordLogout, recordPasswordReset } from "./audit-events";
import { forgetKeptPassword, keptPasswordFor, rememberChoice, rememberLogin, renewRememberedLogin } from "./remember-me";
import { getRoleHomePath, loginPath, safeNextPath } from "./routes";
import { authorize, effectiveRoleOf, getSignedInUser } from "./session";
import { attemptAllowed } from "./throttle";
import { setRecoveredPassword } from "./recovery-server";
import { VIEW_AS_COOKIE } from "../view-as/model";

/** `email` is echoed back so the form keeps it after a failed attempt; passwords never are. */
export type AuthFormState = Readonly<{ error?: AuthErrorCode; email?: string }> | undefined;

function readLocale(formData: FormData): Locale {
  const value = formData.get("locale");
  return typeof value === "string" && isLocale(value) ? value : defaultLocale;
}

function readString(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * The language saved in the account applies on every device it signs in on. A language just chosen on the sign-in
 * page, or the first one an account uses, is saved in it. Never stops the sign-in.
 */
async function applyAccountLocale(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, user: User, shown: Locale) {
  try {
    const store = await cookies();
    const saved = user.user_metadata?.language;
    if (typeof saved === "string" && isLocale(saved) && !store.has(LOCALE_PICKED_COOKIE)) {
      if (saved !== shown) store.set(LOCALE_COOKIE, saved, { path: "/", maxAge: LOCALE_COOKIE_MAX_AGE, sameSite: "lax", secure: process.env.NODE_ENV === "production" });
      return;
    }
    if (saved !== shown) await supabase.auth.updateUser({ data: { language: shown } });
    store.delete(LOCALE_PICKED_COOKIE);
  } catch {
    // The language stays as shown on this device.
  }
}

export async function signIn(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const locale = readLocale(formData);
  const email = readString(formData, "email").trim();
  const typedPassword = readString(formData, "password");
  // Left empty: the password kept on this device for that name, if any.
  const password = typedPassword || (await keptPasswordFor(email)) || "";
  const kept = !typedPassword && password !== "";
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
    if (!(await attemptAllowed(admin, "login", identifier.phone ?? identifier.identifier))) {
      await recordLoginFailure(identifier.identifier, "rate_limited");
      return { error: "rateLimited", email };
    }
    const authEmail = await lookupLoginEmail(admin, identifier.identifier, identifier.phone);
    // ... and one per account, so its username, email and phone share a single allowance.
    if (authEmail && !(await attemptAllowed(admin, "login", `account:${authEmail}`))) {
      await recordLoginFailure(identifier.identifier, "rate_limited");
      return { error: "rateLimited", email };
    }
    if (!authEmail) {
      // No account yet: an applicant with the right password learns the request is still under review.
      const pendingHash = await lookupPendingRequestHash(admin, identifier.identifier, identifier.phone);
      const awaiting = pendingHash !== null && (await bcrypt.compare(password, pendingHash));
      await recordLoginFailure(identifier.identifier, "unknown_account");
      if (kept && !awaiting) return await keptPasswordRefused(email);
      return { error: awaiting ? "pendingApproval" : "invalidCredentials", email };
    }
    const supabase = await createSupabaseServerClient({ persistSession: persist });
    const { data, error } = await supabase.auth.signInWithPassword({ email: authEmail, password });
    if (error || !data.user) {
      const mapped = mapAuthError(error);
      await recordLoginFailure(identifier.identifier, mapped === "rateLimited" ? "rate_limited" : mapped === "invalidCredentials" ? "invalid_credentials" : "other");
      if (kept && mapped === "invalidCredentials") return await keptPasswordRefused(email);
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
    // The accounts that manage everyone else must type theirs every time.
    await rememberLogin(email, persist, role === "admin" || role === "developer" ? null : password);
    await applyAccountLocale(supabase, data.user, locale);
    destination = safeNextPath(formData.get("next")) ?? getRoleHomePath(locale, role);
  } catch {
    return { error: "unavailable", email };
  }

  // Role checks on the destination page decide what the user may actually open.
  redirect(destination);
}

/** The password was changed since it was kept: it is forgotten, and the person is asked to type the new one. */
async function keptPasswordRefused(email: string): Promise<AuthFormState> {
  await forgetKeptPassword();
  return { error: "keptPasswordOld", email };
}

/** The sign-in page's "Forget this account": removes the name and the password kept on this device. */
export async function forgetRememberedLogin(): Promise<void> {
  await rememberLogin("", false, null);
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
  // "Remember me" outlives the session: the sign-in page still has the name and the password.
  await renewRememberedLogin();
  redirect(loginPath(locale, { status: "signedOut" }));
}

export async function updatePassword(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const locale = readLocale(formData);
  const password = readString(formData, "password");
  const confirmation = readString(formData, "confirmPassword");

  // A right recovery code on this device comes before any session (2026-12-24).
  const recovered = await setRecoveredPassword(password, confirmation);
  // The password kept on this device is the old one.
  if (recovered === "done") await forgetKeptPassword();
  if (recovered === "done") redirect(loginPath(locale, { status: "passwordUpdated" }));
  if (recovered) return { error: recovered };

  const auth = await authorize();
  if (!auth.ok && auth.reason === "unauthenticated") return { error: "sessionExpired" };

  const validationError = validateNewPassword(password, confirmation);
  if (validationError) return { error: validationError };

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.updateUser({ password });
    if (error) return { error: mapAuthError(error) };
    await recordPasswordReset(data.user.id);
    await forgetKeptPassword();
    // Require a fresh sign-in with the new password.
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    return { error: "unavailable" };
  }
  redirect(loginPath(locale, { status: "passwordUpdated" }));
}
