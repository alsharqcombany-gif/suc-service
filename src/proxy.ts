import { NextResponse, type NextRequest } from "next/server";
import {
  DEVELOPER_DASHBOARD_PREFIX,
  isPublicPath,
  isSignedOutPage,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  localeInPath,
  needsCleanRedirect,
  resolveLocale,
  toCleanPath,
  toInternalPath,
} from "@/features/auth/clean-routes";
import { loginPath } from "@/features/auth/routes";
import { getDirection, getLocalizedPath, type Locale } from "@/i18n/config";
import { STATUS_TEXT } from "@/i18n/status-text";
import { REGISTRATION_DEVICE_COOKIE } from "@/features/registration/device";
import { decodeViewAs, isViewReferer, stripViewPrefix, viewAsActive, VIEW_AS_COOKIE, VIEW_AS_HEADER, withViewPrefix } from "@/features/view-as/model";
import { updateSupabaseSession, withSessionCookies } from "@/lib/supabase/proxy";

const startSeenCookie = "suc-start-seen";

/**
 * Clean URLs: the browser sees `/`, `/login`, `/trips`, … and this proxy
 * rewrites them to the internal `[locale]/…` route tree (see
 * `features/auth/clean-routes.ts`). Legacy localized or role-prefixed URLs are
 * redirected to their clean form, keeping the language they named.
 *
 * The session gate here is optimistic: every page, action, and route handler
 * re-authorizes on the server.
 */
export async function proxy(request: NextRequest) {
  // Refresh the Supabase session first so every response carries current cookies.
  const session = await updateSupabaseSession(request);
  const { search } = request.nextUrl;
  const requestPath = request.nextUrl.pathname;

  // Email-link handlers live outside the locale tree.
  if (requestPath.startsWith("/auth/")) return session.response;

  // "View as" opens in its own tab under `/view` (see features/view-as/model.ts).
  const ticket = decodeViewAs(request.cookies.get(VIEW_AS_COOKIE)?.value, Date.now());
  const viewing = viewAsActive(session.userId, session.role, ticket);
  const viewPath = stripViewPrefix(requestPath);
  // No view for this session (ended, expired, signed out): the tab continues as the account's own.
  if (viewPath !== null && !viewing) return withSessionCookies(NextResponse.redirect(new URL(`${viewPath}${search}`, request.nextUrl)), session.response);
  // A link or redirect followed inside the view tab stays in the view tab.
  if (viewPath === null && viewing && isViewReferer(request.headers.get("referer"), request.headers.get("host"))) {
    return withSessionCookies(NextResponse.redirect(new URL(`${withViewPrefix(requestPath)}${search}`, request.nextUrl)), session.response);
  }
  const inView = viewPath !== null && viewing;
  const pathname = viewPath ?? requestPath;

  const savedLocale = request.cookies.get(LOCALE_COOKIE)?.value;
  const locale = localeInPath(pathname) ?? resolveLocale(savedLocale, request.headers.get("accept-language"));
  const finish = (response: NextResponse) => rememberLocale(withSessionCookies(response, session.response), locale, savedLocale, request);
  // Inside the view tab every redirect stays under `/view`.
  const redirectTo = (target: string) => finish(NextResponse.redirect(new URL(inView && target.startsWith("/") ? withViewPrefix(target) : target, request.nextUrl)));
  // In the view tab the viewed role picks the pages. Routing only: pages re-check the view.
  const role = inView ? ticket.role : session.role;

  // Old bookmarks and internal paths (`/ar/…`, `/ar/roles/followup`, `/admin/…`).
  if (needsCleanRedirect(pathname)) return redirectTo(`${toCleanPath(pathname, role)}${search}`);

  // A device waiting on a registration request sees only the pending page until
  // the decision; the page checks the request itself on the server. The cookie
  // grants nothing (it is not a session), so API routes stay closed to it too.
  const waitingDevice = request.cookies.has(REGISTRATION_DEVICE_COOKIE);
  const pendingPath = getLocalizedPath(locale, "register-pending");
  if (waitingDevice && !session.userId && pathname !== pendingPath) return redirectTo(pendingPath);

  // Every address opens its own page, typed, bookmarked, or refreshed (v3 brief §8, 2026-12-15:
  // a refresh keeps the route and query). This replaces the 2026-12-08 rule that sent typed
  // addresses to the dashboard: browsers send the same headers for a refresh, so it also sent every
  // refresh home. Pages still authorize every request; a page the role may not open redirects there.

  // The Auth server did not answer: say so instead of sending a signed-in person to sign in again.
  if (session.unavailable && !isPublicPath(pathname)) return finish(unavailableResponse(locale));

  if (!session.userId) {
    if (pathname === "/") return redirectTo(getLocalizedPath(locale, request.cookies.has(startSeenCookie) ? "login" : "start"));
    if (!isPublicPath(pathname)) {
      return redirectTo(loginPath(locale, {
        // Resumed after sign-in (validated there by `safeNextPath`).
        next: `${pathname}${search}`,
        error: session.hadSessionCookie ? "sessionExpired" : undefined,
      }));
    }
  } else if (session.role) {
    // Without a role the account is sent to sign-in with a notice, so it is left alone here.
    if (isSignedOutPage(pathname)) {
      // Pages verify the session with the Auth server and send a revoked one here, while the JWT alone
      // still looks signed in: bouncing back to "/" looped until the JWT expired (QA 2026-12-15,
      // ERR_TOO_MANY_REDIRECTS). Confirm first; a revoked session is cleared and sign-in is shown.
      if (await session.confirmUser()) return redirectTo("/");
      if (!request.nextUrl.searchParams.has("error")) return redirectTo(loginPath(locale, { error: "sessionExpired" }));
    }
  }

  // Business dashboards other than the user's own are a Developer-only view; `/` is everyone's dashboard.
  if (pathname.split("/")[1] === DEVELOPER_DASHBOARD_PREFIX && role !== "developer") return redirectTo("/");

  const internal = new URL(`${toInternalPath(pathname, locale, role)}${search}`, request.nextUrl);
  // Forward the refreshed request cookies to the rendered page, as NextResponse.next({ request }) does.
  // Only the proxy marks a request as a view; a client-sent marker is dropped.
  const headers = new Headers(request.headers);
  headers.delete(VIEW_AS_HEADER);
  if (inView) headers.set(VIEW_AS_HEADER, "1");
  const response = finish(NextResponse.rewrite(internal, { request: { headers } }));

  if (pathname === "/start" && !request.cookies.has(startSeenCookie)) {
    response.cookies.set(startSeenCookie, "1", {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
  }
  // Signed in (approval completed, or another account): the device link is obsolete.
  if (waitingDevice && session.userId) response.cookies.delete(REGISTRATION_DEVICE_COOKIE);

  return response;
}

/** A plain page: the app's own pages need the session that could not be read. The retry link opens the same address. */
function unavailableResponse(locale: Locale): NextResponse {
  const text = STATUS_TEXT[locale];
  return new NextResponse(
    `<!doctype html><html lang="${locale}" dir="${getDirection(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SUC Services</title></head>`
    + `<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6f9;color:#14213d;font:16px/1.7 Tahoma,sans-serif;text-align:center"><main style="max-width:420px;padding:24px"><h1 style="font-size:22px">${text.title}</h1><p>${text.description}</p>`
    + `<p><a href="" style="display:inline-block;padding:10px 28px;border-radius:12px;background:#253d93;color:#fff;text-decoration:none">${text.retry}</a></p></main></body></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Retry-After": "10" } },
  );
}

/** Saves the request's language so it survives navigation, refreshes, and later visits. */
function rememberLocale(response: NextResponse, locale: Locale, saved: string | undefined, request: NextRequest): NextResponse {
  if (saved === locale) return response;
  // Readable by the language picker, which updates it before reloading.
  response.cookies.set(LOCALE_COOKIE, locale, {
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
  });
  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)"],
};
