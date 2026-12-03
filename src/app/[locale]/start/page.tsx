import Link from "next/link";
import { SUCServiceLogo } from "@/components/branding/suc-service-logo";
import { LocaleSwitcher } from "@/components/i18n/locale-switcher";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { notFound } from "next/navigation";

export default async function StartPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const messages = await getMessages(localeParam);

  return (
    <main className="suc-ds auth-page start-page" data-locale={localeParam}>
      <header className="auth-toolbar start-toolbar">
        <LocaleSwitcher locale={localeParam} path="start" label={messages.common.languageLabel} />
      </header>
      <section className="start-content" aria-label={messages.appName}>
        <SUCServiceLogo priority />
        <Link className="btn primary start-button" href={getLocalizedPath(localeParam, "login")}>
          {messages.auth.start}
        </Link>
      </section>
    </main>
  );
}
