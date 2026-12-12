import { defaultLocale, isLocale, locales, type Locale } from "../../i18n/config";
import { FIELD_ROLE_KEYS, isDashboardKey, type SystemRoleKey } from "../../lib/roles";

/**
 * Clean public URLs.
 *
 * The browser only ever sees paths such as `/`, `/login`, `/trips` or
 * `/vehicles/{id}`. The locale and the role's section namespace are internal:
 * the proxy rewrites a clean path to the route tree under `src/app/[locale]/…`
 * (for example `/trips` → `/ar/followup/trips` for Follow-up). The locale comes
 * from the `suc-locale` cookie; the namespace from the signed-in role.
 *
 * The mapping only chooses which page renders. Every page and action still
 * authorizes on the server (`requireUser` / `authorize`), so a wrong or forged
 * mapping can never open another role's data.
 */

export const LOCALE_COOKIE = "suc-locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

type Namespace = "admin" | "followup" | "supervisor" | "developer" | "field";

/** Top-level clean segments served from each internal namespace. */
const NAMESPACE_SEGMENTS: Readonly<Record<Namespace, ReadonlySet<string>>> = {
  admin: new Set(["branches", "reports", "trips", "saved", "communications", "vault", "support", "registration-requests"]),
  followup: new Set(["vehicles", "cards", "worker-evaluation", "maintenance-centers", "notifications", "trips", "saved", "communications", "support"]),
  supervisor: new Set(["maintenance-cards", "workshops", "trips", "communications", "notifications", "support"]),
  developer: new Set(["users", "activity"]),
  field: new Set(["work", "excellence", "trips", "vehicle", "notifications"]),
};

/** Namespaces a role's own pages come from, in order of preference. */
const ROLE_NAMESPACES: Readonly<Record<SystemRoleKey, readonly Namespace[]>> = {
  admin: ["admin"],
  followup: ["followup"],
  supervisor: ["supervisor"],
  worker: [],
  driver: [],
  // Developer works from Admin's pages and can open the other roles' record pages.
  developer: ["developer", "admin", "followup", "supervisor"],
};

/** Segments that always use the shared (non-namespaced) page for these roles. */
const SHARED_FOR_ROLE: Readonly<Partial<Record<SystemRoleKey, ReadonlySet<string>>>> = {
  admin: new Set(["notifications"]),
  developer: new Set(["notifications"]),
  // The shared field dashboard (Worker, Driver) serves its pages from the shared tree.
  ...Object.fromEntries(FIELD_ROLE_KEYS.map((role) => [role, new Set(["support"])])),
};

const INTERNAL_PREFIXES = new Set<string>(["admin", "followup", "supervisor", "developer", "field", "roles"]);

/** Clean pages reachable without a session. */
const PUBLIC_PAGES = new Set(["start", "login", "forgot-password", "reset-password", "register"]);

/** Developer-only clean path for opening a business role's dashboard: `/dashboards/{role}`. */
export const DEVELOPER_DASHBOARD_PREFIX = "dashboards";

function segmentsOf(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function isPublicPath(pathname: string): boolean {
  const [page, ...rest] = segmentsOf(pathname);
  if (!page || !PUBLIC_PAGES.has(page)) return false;
  if (rest.length === 0) return true;
  return page === "register" && rest.length === 1 && rest[0] === "pending";
}

/** Sign-in pages; a signed-in user with a role is sent to their dashboard instead. */
const SIGNED_OUT_PAGES = new Set(["start", "login", "forgot-password", "register"]);

export function isSignedOutPage(pathname: string): boolean {
  const first = segmentsOf(pathname)[0];
  return Boolean(first && SIGNED_OUT_PAGES.has(first) && isPublicPath(pathname));
}

/**
 * Whether the browser opened this page from its address bar, a bookmark, or a
 * pasted link rather than from the app: Fetch Metadata marks only those
 * navigations `Sec-Fetch-Site: none` (links, refresh, and back/forward within
 * the app are `same-origin`). Without the header (old browsers) this is false.
 */
export function isAddressBarNavigation(headers: { get(name: string): string | null }): boolean {
  return headers.get("sec-fetch-site") === "none" && headers.get("sec-fetch-mode") === "navigate";
}

/**
 * Pages a signed-in user may open from the address bar (user decision
 * 2026-12-08: other pages open only from inside the app). Besides the
 * dashboard, these are the pages the server redirects a typed `/` or an email
 * link to: profile completion and password reset.
 */
const ADDRESS_BAR_PAGES = new Set(["/", "/account/profile", "/reset-password"]);

export function opensFromAddressBar(pathname: string): boolean {
  return ADDRESS_BAR_PAGES.has(`/${segmentsOf(pathname).join("/")}`);
}

/** The internal namespace serving a clean top-level segment for a role, or null for shared pages. */
function namespaceFor(segment: string, role: SystemRoleKey | null): Namespace | null {
  if (role && SHARED_FOR_ROLE[role]?.has(segment)) return null;
  if (role && FIELD_ROLE_KEYS.includes(role as (typeof FIELD_ROLE_KEYS)[number]) && NAMESPACE_SEGMENTS.field.has(segment)) return "field";
  if (role) {
    for (const namespace of ROLE_NAMESPACES[role]) if (NAMESPACE_SEGMENTS[namespace].has(segment)) return namespace;
  }
  // Another role's page: route it to its owner so the page's own server check
  // redirects the user to their dashboard (or to sign-in), as before.
  if (segment === "notifications" || segment === "support") return null;
  for (const namespace of ["admin", "followup", "supervisor", "developer"] as const) {
    if (NAMESPACE_SEGMENTS[namespace].has(segment)) return namespace;
  }
  return null;
}

/**
 * The internal route path for a clean path. `/` is the role dispatcher
 * (`src/app/[locale]/page.tsx`), which renders the signed-in user's dashboard.
 */
export function toInternalPath(pathname: string, locale: Locale, role: SystemRoleKey | null): string {
  const segments = segmentsOf(pathname);
  if (segments.length === 0) return `/${locale}`;
  const [first, second] = segments;
  if (first === DEVELOPER_DASHBOARD_PREFIX && segments.length === 2 && isDashboardKey(second)) {
    return `/${locale}/roles/${second}`;
  }
  const namespace = namespaceFor(first, role);
  const rest = `/${segments.join("/")}`;
  return namespace ? `/${locale}/${namespace}${rest}` : `/${locale}${rest}`;
}

/**
 * The clean equivalent of a legacy or internal path (with or without a locale
 * prefix), used to redirect old links and bookmarks. Role dashboards collapse
 * to `/`; the Developer keeps a clean link to the business dashboard it opened.
 */
export function toCleanPath(pathname: string, role: SystemRoleKey | null): string {
  let segments = segmentsOf(pathname);
  if (segments[0] && isLocale(segments[0])) segments = segments.slice(1);
  const [first, second] = segments;
  if (!first) return "/";
  if (first === "roles") {
    return role === "developer" && second && isDashboardKey(second) && segments.length === 2 ? `/${DEVELOPER_DASHBOARD_PREFIX}/${second}` : "/";
  }
  if (INTERNAL_PREFIXES.has(first)) segments = segments.slice(1);
  if (first === "admin" && segments[0] === "registration-requests" && segments.length === 1) return "/notifications";
  return segments.length ? `/${segments.join("/")}` : "/";
}

/** Whether a path still carries an internal locale or role segment and must be redirected to its clean form. */
export function needsCleanRedirect(pathname: string): boolean {
  const first = segmentsOf(pathname)[0];
  return Boolean(first && (isLocale(first) || INTERNAL_PREFIXES.has(first)));
}

/** The locale named by a legacy path's first segment, if any. */
export function localeInPath(pathname: string): Locale | null {
  const first = segmentsOf(pathname)[0];
  return first && isLocale(first) ? first : null;
}

/** The first supported locale in an `Accept-Language` header, by quality. */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const quality = q ? Number(q.slice(2)) : 1;
      return { tag: tag.trim().toLowerCase(), quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((entry) => entry.tag && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const { tag } of ranked) {
    const primary = tag.split("-")[0];
    const match = locales.find((locale) => locale === primary);
    if (match) return match;
  }
  return null;
}

/** The request locale: the saved preference, then the browser's languages, then the default. */
export function resolveLocale(cookieValue: string | null | undefined, acceptLanguage: string | null | undefined): Locale {
  if (cookieValue && isLocale(cookieValue)) return cookieValue;
  return localeFromAcceptLanguage(acceptLanguage) ?? defaultLocale;
}
