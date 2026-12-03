import { NextResponse, type NextRequest } from "next/server";
import { defaultLocale, isLocale } from "@/i18n/config";
import { isPublicLocalizedPath, loginPath } from "@/features/auth/routes";
import { updateSupabaseSession, withSessionCookies } from "@/lib/supabase/proxy";

const startSeenCookie = "suc-start-seen";

export async function proxy(request: NextRequest) {
  // Refresh the Supabase session first so every response carries current cookies.
  const session = await updateSupabaseSession(request);
  const { pathname } = request.nextUrl;
  const firstSegment = pathname.split("/")[1];

  // Email-link handlers live outside the locale tree.
  if (pathname.startsWith("/auth/")) return session.response;

  if (firstSegment && isLocale(firstSegment)) {
    // Optimistic gate only: pages and actions re-check through the server DAL.
    if (!session.userId && !isPublicLocalizedPath(pathname)) {
      const loginUrl = request.nextUrl.clone();
      const target = new URL(
        loginPath(firstSegment, {
          next: `${pathname}${request.nextUrl.search}`,
          error: session.hadSessionCookie ? "sessionExpired" : undefined,
        }),
        loginUrl,
      );
      return withSessionCookies(NextResponse.redirect(target), session.response);
    }

    if (pathname === `/${firstSegment}/start` && !request.cookies.has(startSeenCookie)) {
      session.response.cookies.set(startSeenCookie, "1", {
        httpOnly: true,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
      });
    }

    return session.response;
  }

  const localizedUrl = request.nextUrl.clone();
  if (pathname === "/") {
    const destination = request.cookies.has(startSeenCookie) ? "login" : "start";
    localizedUrl.pathname = `/${defaultLocale}/${destination}`;
  } else {
    localizedUrl.pathname = `/${defaultLocale}${pathname}`;
  }

  return withSessionCookies(NextResponse.redirect(localizedUrl), session.response);
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
