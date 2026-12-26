import "server-only";
import { cookies } from "next/headers";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";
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

/** After a sign-in: keeps the typed name for the next one, or forgets it when "Remember me" was not ticked. */
export async function rememberLogin(typed: string, persist: boolean) {
  const cookieStore = await cookies();
  const name = persist ? readRememberedLogin(typed) : undefined;
  if (name) cookieStore.set(REMEMBERED_LOGIN_COOKIE, name, rememberedLoginOptions(process.env.NODE_ENV === "production"));
  else cookieStore.delete(REMEMBERED_LOGIN_COOKIE);
}

/** The name kept on this device, for the sign-in page. */
export async function rememberedLogin(): Promise<string | undefined> {
  return readRememberedLogin((await cookies()).get(REMEMBERED_LOGIN_COOKIE)?.value);
}

/** At sign-out the name stays, with its full life again. */
export async function renewRememberedLogin() {
  const name = await rememberedLogin();
  if (name) await rememberLogin(name, true);
}
