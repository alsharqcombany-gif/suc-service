import { getLocalizedPath, type Locale } from "../../i18n/config";
import type { SystemRoleKey } from "../../lib/roles";
import { toCleanPath } from "./clean-routes";

/*
 * Every helper here returns a clean public URL (no locale or role segment);
 * see `clean-routes.ts`. The `locale` arguments are kept for call-site
 * compatibility: the language travels in the `suc-locale` cookie.
 */

/**
 * The dashboard a role lands on. Every role's canonical dashboard is `/`,
 * which renders the signed-in user's own dashboard on the server.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- every role's home is `/`; arguments kept for call sites.
export function getRoleHomePath(_locale: Locale, _role: SystemRoleKey): string {
  return "/";
}

/**
 * The role's Technical Support page. `/support` resolves to the page inside
 * the role's own navigation (Admin, Developer, Follow-up, Maintenance
 * Supervisor) or the shared page (Worker, Driver). `ticket` opens that ticket.
 */
export function getSupportPath(_locale: Locale, _role: SystemRoleKey, ticket?: string): string {
  return ticket ? `/support?ticket=${encodeURIComponent(ticket)}` : "/support";
}

/** Paths that must never be a post-login or email-link destination. */
const NON_PAGE_PREFIXES = ["/api/", "/_next/", "/auth/"];

/**
 * Accepts only same-origin application page paths for post-login and
 * email-link redirects, preventing open redirects (`//evil.com`, `https://…`,
 * `/\evil.com`). Legacy localized paths are converted to their clean form.
 * Returns null for anything else.
 */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  // Encoded backslashes are never part of an application path.
  if (/%5c/i.test(value)) return null;

  let url: URL;
  try {
    url = new URL(value, "http://localhost");
  } catch {
    return null;
  }
  if (url.origin !== "http://localhost") return null;
  if (url.pathname === "/api" || NON_PAGE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return null;
  return `${toCleanPath(url.pathname, null)}${url.search}`;
}

export function loginPath(locale: Locale, params?: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) if (value) search.set(key, value);
  const query = search.toString();
  return `${getLocalizedPath(locale, "login")}${query ? `?${query}` : ""}`;
}
