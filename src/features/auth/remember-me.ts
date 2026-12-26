import "server-only";
import { cookies } from "next/headers";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";
import { parseLoginIdentifier } from "../registration/model";
import { KEPT_PASSWORD_COOKIE, KEPT_PASSWORD_MAX_AGE, openPassword, sealPassword } from "./kept-password";
import { readRememberedLogin, REMEMBERED_LOGIN_COOKIE, rememberedLoginOptions } from "./remembered-login";

const REMEMBER_ME_MAX_AGE = 400 * 24 * 60 * 60;

/**
 * Stores the sign-in "Remember me" choice. Readable by the browser client so
 * token refreshes keep the same session-cookie policy (see `cookie-policy.ts`).
 */
export async function rememberChoice(persist: boolean) {
  const cookieStore = await cookies();
  cookieStore.set(REMEMBER_ME_COOKIE, persist ? "1" : "0", {
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    httpOnly: false,
    ...(persist ? { maxAge: REMEMBER_ME_MAX_AGE } : {}),
  });
}

/**
 * After a sign-in: keeps the typed name and the password for the next one, or forgets both when "Remember me" was not
 * ticked. `password` null: only the name is kept.
 */
export async function rememberLogin(typed: string, persist: boolean, password: string | null) {
  const cookieStore = await cookies();
  const secure = process.env.NODE_ENV === "production";
  const name = persist ? readRememberedLogin(typed) : undefined;
  if (name) cookieStore.set(REMEMBERED_LOGIN_COOKIE, name, rememberedLoginOptions(secure));
  else cookieStore.delete(REMEMBERED_LOGIN_COOKIE);
  const login = name && parseLoginIdentifier(name);
  const sealed = login && password ? sealPassword(process.env.SUPABASE_SECRET_KEY, login.phone ?? login.identifier, password) : undefined;
  if (sealed) cookieStore.set(KEPT_PASSWORD_COOKIE, sealed, { ...rememberedLoginOptions(secure), maxAge: KEPT_PASSWORD_MAX_AGE });
  else cookieStore.delete(KEPT_PASSWORD_COOKIE);
}

/** The name kept on this device, for the sign-in page. */
export async function rememberedLogin(): Promise<string | undefined> {
  return readRememberedLogin((await cookies()).get(REMEMBERED_LOGIN_COOKIE)?.value);
}

/** The password kept on this device for this sign-in name (a phone in any format). Server only: never sent to a page. */
export async function keptPasswordFor(typed: string | undefined): Promise<string | undefined> {
  const login = typed ? parseLoginIdentifier(typed) : null;
  const kept = openPassword(process.env.SUPABASE_SECRET_KEY, (await cookies()).get(KEPT_PASSWORD_COOKIE)?.value);
  return login && kept?.login === (login.phone ?? login.identifier) ? kept.password : undefined;
}

/** The kept password no longer works (it was changed): the name stays. */
export async function forgetKeptPassword() {
  (await cookies()).delete(KEPT_PASSWORD_COOKIE);
}

/** At sign-out the name and the password stay, with their full life again. */
export async function renewRememberedLogin() {
  const name = await rememberedLogin();
  if (name) await rememberLogin(name, true, (await keptPasswordFor(name)) ?? null);
}
