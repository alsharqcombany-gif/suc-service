"use client";

import { useParams } from "next/navigation";
import { defaultLocale, isLocale, localeLabels, locales, type Locale } from "@/i18n/config";
import { saveLocaleAndReload } from "@/components/i18n/save-locale";

type HeaderLocaleSwitcherProps = Readonly<{ label: string; locale?: Locale }>;

/**
 * Compact language chip for the dashboard header icon group. Shows the
 * current language code (AR, EN, HI, UR); the native select lists all four.
 */
export function HeaderLocaleSwitcher({ label, locale: localeProp }: HeaderLocaleSwitcherProps) {
  const params = useParams<{ locale?: string }>();
  const locale: Locale = localeProp ?? (params?.locale && isLocale(params.locale) ? params.locale : defaultLocale);

  return (
    <label className="intro-locale" title={label}>
      <span className="intro-locale-code" aria-hidden="true">{locale.toUpperCase()}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
      <select
        value={locale}
        aria-label={label}
        onChange={(event) => void saveLocaleAndReload(event.currentTarget.value as Locale)}
      >
        {locales.map((code) => <option key={code} value={code} lang={code}>{localeLabels[code]}</option>)}
      </select>
    </label>
  );
}
