"use client";

import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/features/auth/clean-routes";
import { localeLabels, locales, type Locale } from "@/i18n/config";

type LocaleSwitcherProps = Readonly<{ locale: Locale; label: string }>;

/**
 * Saves the chosen language in the `suc-locale` cookie and reloads the same
 * clean URL; the proxy renders every later page in that language.
 */
export function LocaleSwitcher({ locale, label }: LocaleSwitcherProps) {
  return (
    <label className="search-control locale-picker">
      <svg className="locale-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
      </svg>
      <span className="sr-only">{label}</span>
      <select
        className="locale-select"
        value={locale}
        dir="auto"
        aria-label={label}
        onChange={(event) => {
          const nextLocale = event.currentTarget.value as Locale;
          const secure = window.location.protocol === "https:" ? "; secure" : "";
          document.cookie = `${LOCALE_COOKIE}=${nextLocale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax${secure}`;
          window.location.reload();
        }}
      >
        {locales.map((code) => <option key={code} value={code}>{localeLabels[code]}</option>)}
      </select>
      <svg className="locale-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
    </label>
  );
}
