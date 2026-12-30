export const locales = ["ar", "en", "hi", "ur"] as const;

export type Locale = (typeof locales)[number];
export type Direction = "ltr" | "rtl";
export const ADMIN_PAGE_KEYS = ["dashboard", "branches", "notifications", "reports", "excellence", "trips", "saved", "communications", "vault", "support"] as const;
export type AdminPageKey = (typeof ADMIN_PAGE_KEYS)[number];
export const FOLLOWUP_PAGE_KEYS = ["vehicles", "worker-evaluation", "maintenance-centers", "notifications", "trips", "saved", "communications", "support"] as const;
export type FollowupPageKey = (typeof FOLLOWUP_PAGE_KEYS)[number];
/** Applications Department sidebar pages (2026-12-22), after its dashboard. */
export const APPLICATIONS_PAGE_KEYS = ["drivers", "trips", "notifications", "communications", "support"] as const;
export type ApplicationsPageKey = (typeof APPLICATIONS_PAGE_KEYS)[number];
/** Supervisor sidebar pages; "bank-account" and "inventory" since 2026-12-22. */
export const SUPERVISOR_PAGE_KEYS = ["maintenance-cards", "workshops", "bank-account", "inventory", "trips", "communications", "notifications", "support"] as const;
export type SupervisorPageKey = (typeof SUPERVISOR_PAGE_KEYS)[number];
export const DEVELOPER_PAGE_KEYS = ["overview", "notifications", "users", "activity", "tables", "settings"] as const;
export type DeveloperPageKey = (typeof DEVELOPER_PAGE_KEYS)[number];
export const ADMIN_SECTION_KEYS = ["branches", "reports", "excellence", "trips", "saved", "communications", "vault", "support"] as const;
export type AdminSectionKey = (typeof ADMIN_SECTION_KEYS)[number];
export type AppPath =
  | "dashboard"
  | "start"
  | "login"
  | "register"
  | "register-pending"
  | "terms"
  | "agreement"
  | "terms-approvals"
  | "account-profile"
  | "account-settings"
  | "account-sync"
  | "notifications"
  | "forgot-password"
  | "reset-password";

export const defaultLocale: Locale = "ar";

export const localeLabels: Record<Locale, string> = {
  ar: "العربية",
  en: "English",
  hi: "हिन्दी",
  ur: "اردو",
};

export function isLocale(value: string): value is Locale {
  return locales.some((locale) => locale === value);
}

export function getDirection(locale: Locale): Direction {
  return locale === "ar" || locale === "ur" ? "rtl" : "ltr";
}

/*
 * Path builders return clean public URLs: no locale and no role segment
 * (see `src/features/auth/clean-routes.ts`). The proxy rewrites them to the
 * internal `[locale]/…` routes; the language travels in the `suc-locale`
 * cookie. `locale` stays in the signatures for call-site compatibility.
 */
export function getLocalizedPath(_locale: Locale, path: AppPath): string {
  if (path === "dashboard") return "/";
  const routeAliases: Partial<Record<AppPath, string>> = {
    "register-pending": "register/pending",
    "account-profile": "account/profile",
    "account-settings": "account/settings",
    "account-sync": "account/sync",
  };
  const routePath = routeAliases[path] ?? path;
  return `/${routePath}`;
}

export function getAdminPagePath(_locale: Locale, page: AdminPageKey): string {
  return page === "dashboard" ? "/" : `/${page}`;
}

export function getFollowupPagePath(_locale: Locale, page: FollowupPageKey | "dashboard"): string {
  return page === "dashboard" ? "/" : `/${page}`;
}

export function getSupervisorPagePath(_locale: Locale, page: SupervisorPageKey | "dashboard"): string {
  return page === "dashboard" ? "/" : `/${page}`;
}

export function getDeveloperPagePath(_locale: Locale, page: DeveloperPageKey): string {
  return page === "overview" ? "/" : `/${page}`;
}

export function isFollowupPageKey(value: string): value is FollowupPageKey {
  return FOLLOWUP_PAGE_KEYS.some((page) => page === value);
}

export function isApplicationsPageKey(value: string): value is ApplicationsPageKey {
  return APPLICATIONS_PAGE_KEYS.some((page) => page === value);
}

export function getApplicationsPagePath(_locale: Locale, page: ApplicationsPageKey | "dashboard"): string {
  return page === "dashboard" ? "/" : `/${page}`;
}

export function isSupervisorPageKey(value: string): value is SupervisorPageKey {
  return SUPERVISOR_PAGE_KEYS.some((page) => page === value);
}

export function isAdminSectionKey(value: string): value is AdminSectionKey {
  return ADMIN_SECTION_KEYS.some((page) => page === value);
}
