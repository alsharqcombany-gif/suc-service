import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { TERMS_INTRO, TERMS_SECTIONS, TERMS_TITLE } from "@/features/terms/content";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/** The terms, a page of their own over the whole width (user request 2026-12-30), opened in a new tab by the registration form. Open to everyone: they are read before there is an account. */
export default async function TermsPage({ params }: PageProps<"/[locale]/terms">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const messages = await getMessages(localeParam);
  const words = messages.auth.registration.terms;

  return (
    <AuthScreen locale={localeParam} messages={messages} title={words.title} description={localeParam === "ar" ? undefined : words.arabicOnly} cardClassName="terms-card">
      <article className="terms-text" lang="ar" dir="rtl">
        <p className="terms-name">{TERMS_TITLE}</p>
        <p>{TERMS_INTRO}</p>
        {TERMS_SECTIONS.map(({ title, lines }) => (
          <section key={title}>
            <h2>{title}</h2>
            <ul>{lines.map((line) => <li key={line}>{line}</li>)}</ul>
          </section>
        ))}
      </article>
    </AuthScreen>
  );
}
