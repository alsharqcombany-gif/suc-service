import { notFound } from "next/navigation";
import { ContentTextProvider } from "@/components/i18n/content-text";
import { OutlineWatch } from "@/components/layout/page-status";
import { TourHost } from "@/components/tour/tour-host";
import { getDirection, isLocale, locales } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { SAKAKA_ALL_BRANCHES_LABEL } from "@/lib/roles";

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  // Stored in Arabic by the app itself, so its own dictionaries translate it.
  const known = { [SAKAKA_ALL_BRANCHES_LABEL]: (await getMessages(localeParam)).onboarding.allSakakaBranches };
  return (
    <div className="suc-locale-root" data-locale={localeParam} lang={localeParam} dir={getDirection(localeParam)}>
      <ContentTextProvider locale={localeParam} known={known}>{children}</ContentTextProvider>
      {/* The first-use tour (2026-12-28), over whatever page is open. */}
      <TourHost />
      <OutlineWatch />
    </div>
  );
}
