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
import { pendingTerms } from "@/features/terms/pending";
import { worksInMaintenance } from "@/features/controls/model";
import { readControls } from "@/features/controls/server";
import { getDirection, getLocalizedPath, type Locale } from "@/i18n/config";
import { STATUS_TEXT } from "@/i18n/status-text";
import { REGISTRATION_DEVICE_COOKIE } from "@/features/registration/device";
import { decodeViewAs, isViewReferer, stripViewPrefix, viewAsActive, VIEW_AS_COOKIE, VIEW_AS_HEADER, withViewPrefix } from "@/features/view-as/model";
import { mayKeepPage, OFFLINE_PAGE_HEADER, offlineRoles } from "@/features/offline/switch";
import { serviceReachable } from "@/lib/supabase/reachable";
import { updateSupabaseSession, withSessionCookies } from "@/lib/supabase/proxy";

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
  if (session.unavailable && !isPublicPath(pathname)) return finish(noticeResponse(locale, "unavailable"));

  const read = session.userId ? await readControls() : null;
  // The database cannot be reached (user report 2026-12-28): said before the page starts, while the answer can still be a failure.
  // A page that fails half-way arrives as a success, and the device would not open its own copy (`public/sw.js`).
  if (read && !read.answered && request.method === "GET" && !isPublicPath(pathname) && !(await serviceReachable())) return finish(noticeResponse(locale, "unavailable"));

  // Closed by the Developer (user request 2026-12-28). The Admin and the Developer stay in; the server refuses the others' requests too.
  const controls = read?.controls ?? null;
  if (controls?.maintenance && session.role && !worksInMaintenance(session.role) && !isPublicPath(pathname)) return finish(noticeResponse(locale, "maintenance"));

  if (!session.userId) {
    if (pathname === "/") return redirectTo(getLocalizedPath(locale, "login"));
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

  // Not agreed to the terms yet (user request 2026-12-30): the agreement window in place of every page, at the same address.
  // Whoever is signed in is asked, also in the view tab. An action is not a page: the server refuses it by itself.
  if (session.userId && session.role && !isPublicPath(pathname) && !request.headers.has("next-action")
    // Not known now: the page checks again on the server, and does not open on a guess.
    && (await pendingTerms(session.userId).catch(() => null)) !== null) {
    return finish(NextResponse.rewrite(new URL(`/${locale}/agreement`, request.nextUrl), { request: { headers: withoutViewMark(request) } }));
  }

  // Business dashboards other than the user's own are a Developer-only view; `/` is everyone's dashboard.
  if (pathname.split("/")[1] === DEVELOPER_DASHBOARD_PREFIX && role !== "developer") return redirectTo("/");

  const internal = new URL(`${toInternalPath(pathname, locale, role)}${search}`, request.nextUrl);
  // Forward the refreshed request cookies to the rendered page, as NextResponse.next({ request }) does.
  // Only the proxy marks a request as a view; a client-sent marker is dropped.
  const headers = withoutViewMark(request);
  if (inView) headers.set(VIEW_AS_HEADER, "1");
  const response = finish(NextResponse.rewrite(internal, { request: { headers } }));

  // Marks a page the device may keep for opening without a connection (`public/sw.js`), and whose it is.
  if (session.userId && !inView && offlineRoles(controls?.offline)(session.role) && mayKeepPage(pathname)) response.headers.set(OFFLINE_PAGE_HEADER, session.userId);

  // Signed in (approval completed, or another account): the device link is obsolete.
  if (waitingDevice && session.userId) response.cookies.delete(REGISTRATION_DEVICE_COOKIE);

  return response;
}

function withoutViewMark(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  headers.delete(VIEW_AS_HEADER);
  return headers;
}

/** A forced refresh (Ctrl+Shift+R) goes past the device's copies (`public/sw.js`): loaded once more, as usual, the copy opens. */
const TRY_COPY = `<script>(function(){try{var w=navigator.serviceWorker,k="suc-forced",t=+sessionStorage.getItem(k)||0;if(w&&!w.controller&&Date.now()-t>30000)w.getRegistration("/").then(function(r){if(r&&r.active){sessionStorage.setItem(k,Date.now());location.reload()}})}catch(e){}})()</script>`;

/** Asks quietly whether the services answer again, less and less often, and opens the page then: it is not loaded over and over meanwhile (user report 2026-12-31). */
const WAIT_BACK = `<script>(function(){var w=5000;function ask(){fetch("/api/ping?service",{method:"HEAD",cache:"no-store"}).then(function(r){if(r.status<500)location.reload();else later()},later)}function later(){setTimeout(ask,w);w=Math.min(w*2,60000)}later();addEventListener("online",ask)})()</script>`;

/** A plain page: the app's own pages need the session that could not be read, or are closed for maintenance (loaded again every minute then). The retry link opens the same address. */
function noticeResponse(locale: Locale, kind: "unavailable" | "maintenance"): NextResponse {
  const words = STATUS_TEXT[locale];
  const closed = kind === "maintenance";
  const text = { title: closed ? words.maintenanceTitle : words.title, description: closed ? words.maintenanceDescription : words.description, retry: words.retry };
  return new NextResponse(
    `<!doctype html><html lang="${locale}" dir="${getDirection(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${closed ? `<meta http-equiv="refresh" content="60">` : `<noscript><meta http-equiv="refresh" content="30"></noscript>`}<title>SUC Services</title></head>`
    + `<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6f9;color:#14213d;font:16px/1.7 Tahoma,sans-serif;text-align:center"><main style="max-width:420px;padding:24px"><h1 style="font-size:22px">${text.title}</h1><p>${text.description}</p>`
    + `<p><a href="" style="display:inline-block;padding:10px 28px;border-radius:12px;background:#253d93;color:#fff;text-decoration:none">${text.retry}</a></p></main>${closed ? "" : TRY_COPY + WAIT_BACK}</body></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Retry-After": closed ? "60" : "10", ...(closed ? { "X-Suc-Closed": "1" } : {}) } },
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
