export const locales = ["ar", "en", "hi", "ur"] as const;

export type Locale = (typeof locales)[number];
export type Direction = "ltr" | "rtl";
export const ADMIN_PAGE_KEYS = ["dashboard", "branches", "notifications", "reports", "trips", "saved", "communications", "support"] as const;
export type AdminPageKey = (typeof ADMIN_PAGE_KEYS)[number];
export const FOLLOWUP_PAGE_KEYS = ["vehicles", "worker-evaluation", "maintenance-centers", "notifications", "trips", "saved", "communications", "support"] as const;
export type FollowupPageKey = (typeof FOLLOWUP_PAGE_KEYS)[number];
export const SUPERVISOR_PAGE_KEYS = ["maintenance-cards", "workshops", "trips", "communications", "notifications", "support"] as const;
export type SupervisorPageKey = (typeof SUPERVISOR_PAGE_KEYS)[number];
export const DEVELOPER_PAGE_KEYS = ["overview", "users", "activity"] as const;
export type DeveloperPageKey = (typeof DEVELOPER_PAGE_KEYS)[number];
export const ADMIN_SECTION_KEYS = ["branches", "reports", "trips", "saved", "communications", "support"] as const;
export type AdminSectionKey = (typeof ADMIN_SECTION_KEYS)[number];
export type AppPath =
  | "dashboard"
  | "start"
  | "login"
  | "register"
  | "register-pending"
  | "account-profile"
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

export function getLocalizedPath(locale: Locale, path: AppPath): string {
  if (path === "dashboard") return `/${locale}`;
  const routeAliases: Partial<Record<AppPath, string>> = {
    "register-pending": "register/pending",
    "account-profile": "account/profile",
  };
  const routePath = routeAliases[path] ?? path;
  return `/${locale}/${routePath}`;
}

export function getAdminPagePath(locale: Locale, page: AdminPageKey): string {
  if (page === "dashboard") return `/${locale}/roles/admin`;
  if (page === "notifications") return getLocalizedPath(locale, "notifications");
  return `/${locale}/admin/${page}`;
}

export function getFollowupPagePath(locale: Locale, page: FollowupPageKey | "dashboard"): string {
  return page === "dashboard" ? `/${locale}/roles/followup` : `/${locale}/followup/${page}`;
}

export function getSupervisorPagePath(locale: Locale, page: SupervisorPageKey | "dashboard"): string {
  return page === "dashboard" ? `/${locale}/roles/supervisor` : `/${locale}/supervisor/${page}`;
}

export function getDeveloperPagePath(locale: Locale, page: DeveloperPageKey): string {
  return page === "overview" ? `/${locale}/developer` : `/${locale}/developer/${page}`;
}

export function isFollowupPageKey(value: string): value is FollowupPageKey {
  return FOLLOWUP_PAGE_KEYS.some((page) => page === value);
}

export function isSupervisorPageKey(value: string): value is SupervisorPageKey {
  return SUPERVISOR_PAGE_KEYS.some((page) => page === value);
}

export function isAdminSectionKey(value: string): value is AdminSectionKey {
  return ADMIN_SECTION_KEYS.some((page) => page === value);
}
