import { notFound, redirect } from "next/navigation";
import { TermsGatePage } from "@/components/terms/terms-gate-page";
import { loginPath } from "@/features/auth/routes";
import { AuthUnavailableError, getSignedInUser } from "@/features/auth/session";
import { pendingTerms } from "@/features/terms/pending";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/** What an account that has not agreed to the terms gets at every address (`proxy.ts`). Nothing else of the system is in it. */
export default async function AgreementPage({ params }: PageProps<"/[locale]/agreement">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await getSignedInUser();
  if (!user) redirect(loginPath(locale));
  if (!user.role) redirect(loginPath(locale, { error: "noRole" }));
  const pending = await pendingTerms(user.id, true).catch(() => { throw new AuthUnavailableError(); });
  if (pending === null) redirect(getLocalizedPath(locale, "dashboard"));
  const messages = await getMessages(locale);
  return <main className={`suc-ds locale-${locale} terms-gate-page`}><TermsGatePage copy={messages.terms.gate} locale={locale} userId={user.id} /></main>;
}
