import { notFound } from "next/navigation";
import { TranslatedContent } from "@/components/i18n/translated-content";
import { AppShell } from "@/components/layout/page-shell";
import { TermsApprovalsView } from "@/components/terms/terms-approvals";
import { requireUser } from "@/features/auth/session";
import { loadTermsApprovals, reportTermsError } from "@/features/terms/server";
import { getLocalizedPath, isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";

/** Who has agreed to the terms and who has not (user request 2026-12-30): the Developer only, the Admin does not need it (user request 2026-12-31). Reading only. */
export default async function TermsApprovalsPage({ params }: PageProps<"/[locale]/terms-approvals">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const user = await requireUser(locale, { permission: "support:manage", returnTo: getLocalizedPath(locale, "terms-approvals") });
  const [messages, data] = await Promise.all([
    getMessages(locale),
    loadTermsApprovals().catch((error: unknown) => { reportTermsError("overview", error); return null; }),
  ]);
  return (
    <AppShell locale={locale} messages={messages} activeRole={user.role} activeAdminPage={null} activeTerms user={user}>
      <TranslatedContent locale={locale}><TermsApprovalsView locale={locale} messages={messages} data={data} /></TranslatedContent>
    </AppShell>
  );
}
