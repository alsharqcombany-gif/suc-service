import { notFound } from "next/navigation";
import { AccountRequestsPanel } from "@/components/admin/account-requests-panel";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { getDirection, isLocale } from "@/i18n/config";

export default async function NotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const user = await requireUser(localeParam, { permission: "accounts:review", returnTo: `/${localeParam}/notifications` });
  const [messages, pendingRequests] = await Promise.all([
    getMessages(localeParam),
    listRegistrationRequests(),
  ]);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="notifications" user={user}>
      <NotificationsTabs
        direction={getDirection(localeParam)}
        tabListLabel={messages.notificationsCenter.title}
        operationalLabel={messages.notificationsCenter.operationalTitle}
        urgentLabel={messages.notificationsCenter.urgentLabel}
        accountRequestsLabel={messages.accountReview.title}
        notificationsMessages={messages}
        accountRequestsContent={<AccountRequestsPanel locale={localeParam} messages={messages} result={pendingRequests} />}
      />
    </AppShell>
  );
}
