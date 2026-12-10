import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/features/auth/clean-routes";
import type { Locale } from "@/i18n/config";

/**
 * Saves the chosen language in the `suc-locale` cookie and reloads the same
 * clean URL; the proxy renders every later page in that language.
 */
export function saveLocaleAndReload(nextLocale: Locale) {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${nextLocale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax${secure}`;
  window.location.reload();
}
