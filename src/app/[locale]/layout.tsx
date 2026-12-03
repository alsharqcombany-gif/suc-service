import { notFound } from "next/navigation";
import { getDirection, isLocale, locales } from "@/i18n/config";

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  return (
    <div className="suc-locale-root" data-locale={localeParam} lang={localeParam} dir={getDirection(localeParam)}>
      {children}
    </div>
  );
}
