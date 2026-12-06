import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { SupportPage } from "@/components/support/support-page";
import { getSupportPath } from "@/features/auth/routes";
import { requireUser } from "@/features/auth/session";
import { isTicketId } from "@/features/support/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/**
 * Technical Support for roles without a section navigation (Worker, Driver).
 * Admin, Developer, Follow-up, and Maintenance Supervisor are sent to the
 * support page inside their own navigation, keeping any `?ticket=` link.
 */
export default async function SupportRoute({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam } = await params;
  const { ticket } = await searchParams;
  if (!isLocale(localeParam)) notFound();

  const ticketId = typeof ticket === "string" && isTicketId(ticket) ? ticket : undefined;
  const user = await requireUser(localeParam, { permission: "support:use", returnTo: `/${localeParam}/support` });
  if (user.role !== "worker" && user.role !== "driver") redirect(getSupportPath(localeParam, user.role, ticketId));

  const messages = await getMessages(localeParam);
  const title = messages.navigation.adminPages.support;
  return (
    <AppShell locale={localeParam} messages={messages} activeRole={user.role} activeSupport user={user}>
      <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={ticketId} />
    </AppShell>
  );
}
