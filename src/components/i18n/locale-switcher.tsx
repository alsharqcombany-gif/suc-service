"use client";

import { getLocalizedPath, localeLabels, locales, type AppPath, type Locale } from "@/i18n/config";

type LocaleSwitcherProps = Readonly<{ locale: Locale; path: AppPath; label: string }>;

export function LocaleSwitcher({ locale, path, label }: LocaleSwitcherProps) {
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
          window.location.assign(getLocalizedPath(nextLocale, path));
        }}
      >
        {locales.map((code) => <option key={code} value={code}>{localeLabels[code]}</option>)}
      </select>
      <svg className="locale-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
    </label>
  );
}
