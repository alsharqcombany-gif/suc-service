import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/layout/page-shell";
import { SupportPage } from "@/components/support/support-page";
import { getRoleHomePath } from "@/features/auth/routes";
import { requireUser } from "@/features/auth/session";
import { isTicketId } from "@/features/support/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { isFieldRole } from "@/lib/roles";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Technical Support page of the shared field dashboard (Worker, Driver).
 * For the other roles the proxy serves `/support` from their own section
 * navigation; if they reach this page anyway they are sent to their dashboard
 * (redirecting to `/support` again could loop).
 */
export default async function SupportRoute({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam } = await params;
  const { ticket } = await searchParams;
  if (!isLocale(localeParam)) notFound();

  const ticketId = typeof ticket === "string" && isTicketId(ticket) ? ticket : undefined;
  const user = await requireUser(localeParam, { permission: "support:use", returnTo: "/support" });
  if (!isFieldRole(user.role)) redirect(getRoleHomePath(localeParam, user.role));

  const messages = await getMessages(localeParam);
  const title = messages.navigation.adminPages.support;
  return (
    <AppShell locale={localeParam} messages={messages} activeRole={user.role} activeFieldPage="support" user={user}>
      <TranslatedContent locale={localeParam}>
        <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={ticketId} />
      </TranslatedContent>
    </AppShell>
  );
}
