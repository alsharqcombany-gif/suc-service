import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, localeInPath, resolveLocale } from "@/features/auth/clean-routes";
import { loginPath, safeNextPath } from "@/features/auth/routes";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const OTP_TYPES: readonly EmailOtpType[] = ["recovery", "invite", "magiclink", "email", "email_change", "signup"];

function isOtpType(value: string | null): value is EmailOtpType {
  return OTP_TYPES.some((type) => type === value);
}

/**
 * Completes Supabase email links (password recovery, invitations).
 * Supports the token-hash template (`?token_hash=…&type=recovery`, works on any
 * device) and the PKCE code flow (`?code=…`, same browser that requested it).
 * `next` is restricted to same-origin page paths (legacy localized ones are
 * converted to clean URLs; their language is kept in the locale cookie).
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const rawNext = searchParams.get("next");
  const next = safeNextPath(rawNext);
  const linkLocale = typeof rawNext === "string" ? localeInPath(rawNext.split("?")[0]) : null;
  const locale = linkLocale ?? resolveLocale(request.cookies.get(LOCALE_COOKIE)?.value, request.headers.get("accept-language"));
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const code = searchParams.get("code");

  const supabase = await createSupabaseServerClient();
  let ok = false;
  if (tokenHash && isOtpType(type)) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  } else if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  }

  const destination = ok ? (next ?? "/") : loginPath(locale, { error: "linkInvalid" });
  const response = NextResponse.redirect(new URL(destination, request.nextUrl.origin));
  if (linkLocale) response.cookies.set(LOCALE_COOKIE, linkLocale, { sameSite: "lax", secure: request.nextUrl.protocol === "https:", path: "/", maxAge: LOCALE_COOKIE_MAX_AGE });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
