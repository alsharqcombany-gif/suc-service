import "server-only";
import { cookies } from "next/headers";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";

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
