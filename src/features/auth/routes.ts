import { defaultLocale, getLocalizedPath, isLocale, type Locale } from "../../i18n/config";
import type { SystemRoleKey } from "../../lib/roles";

/** Localized pages reachable without a session. Everything else under a locale requires sign-in. */
const PUBLIC_LOCALIZED_PAGES = new Set(["start", "login", "forgot-password", "reset-password", "register"]);

export function isPublicLocalizedPath(pathname: string): boolean {
  const [, locale, page, ...rest] = pathname.split("/");
  if (!locale || !isLocale(locale) || !page || !PUBLIC_LOCALIZED_PAGES.has(page)) return false;
  if (rest.length === 0) return true;
  return page === "register" && rest.length === 1 && rest[0] === "pending";
}

/**
 * The dashboard a role lands on. Follow-up keeps the existing `/{locale}` dashboard URL.
 * Developer has no dashboard of its own and starts on the system-wide Admin dashboard.
 */
export function getRoleHomePath(locale: Locale, role: SystemRoleKey): string {
  if (role === "followup") return getLocalizedPath(locale, "dashboard");
  return `/${locale}/roles/${role === "developer" ? "admin" : role}`;
}

/**
 * The role's Technical Support page. Admin, Follow-up, and Maintenance
 * Supervisor open it inside their own section navigation; Worker and Driver
 * use the shared `/{locale}/support` page; Developer works from Admin's.
 * `ticket` opens that ticket.
 */
export function getSupportPath(locale: Locale, role: SystemRoleKey, ticket?: string): string {
  const base = role === "admin" || role === "developer" ? `/${locale}/admin/support`
    : role === "followup" ? `/${locale}/followup/support`
    : role === "supervisor" ? `/${locale}/supervisor/support`
    : `/${locale}/support`;
  return ticket ? `${base}?ticket=${encodeURIComponent(ticket)}` : base;
}

/** Locale taken from the first path segment, falling back to the default. */
export function localeFromPath(pathname: string | null | undefined): Locale {
  const segment = pathname?.split("/")[1];
  return segment && isLocale(segment) ? segment : defaultLocale;
}

/**
 * Accepts only same-origin, localized application paths for post-login and
 * email-link redirects, preventing open redirects (`//evil.com`, `https://…`,
 * `/\evil.com`). Returns null for anything else.
 */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;

  let url: URL;
  try {
    url = new URL(value, "http://localhost");
  } catch {
    return null;
  }
  if (url.origin !== "http://localhost") return null;
  if (!isLocale(url.pathname.split("/")[1] ?? "")) return null;
  return `${url.pathname}${url.search}`;
}

export function loginPath(locale: Locale, params?: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) if (value) search.set(key, value);
  const query = search.toString();
  return `${getLocalizedPath(locale, "login")}${query ? `?${query}` : ""}`;
}
