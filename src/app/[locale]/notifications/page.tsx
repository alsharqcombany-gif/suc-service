import { notFound, redirect } from "next/navigation";
import { AccountRequestsPanel } from "@/components/admin/account-requests-panel";
import { RecoveryAccounts } from "@/components/admin/recovery-accounts";
import { RecoveryRequests } from "@/components/admin/recovery-requests";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { AppShell } from "@/components/layout/app-shell";
import { listRecoveryRequests } from "@/features/auth/recovery-server";
import { isViewTabRequest, requireUser } from "@/features/auth/session";
import { loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function NotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const user = await requireUser(localeParam, { permission: "accounts:review", returnTo: "/notifications" });
  // The Developer has no notifications (user decision 2026-12-26); the account requests are on their Users page.
  if (user.role === "developer") redirect("/users");
  const [messages, viewing, pendingRequests, recoveryRequests, feed] = await Promise.all([
    getMessages(localeParam),
    isViewTabRequest(),
    listRegistrationRequests(),
    listRecoveryRequests().catch(() => null),
    loadNotificationsPageFor(user).catch((error: unknown) => {
      reportNotificationError("page", error);
      return null;
    }),
  ]);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="notifications" user={user}>
      <NotificationsTabs
        locale={localeParam}
        initialFeed={feed}
        viewerId={user.id}
        viewerRole={user.role}
        initialFeedFailed={feed === null}
        tabListLabel={messages.notificationsCenter.title}
        operationalLabel={messages.notificationsCenter.operationalTitle}
        urgentLabel={messages.notificationsCenter.urgentLabel}
        accountRequestsLabel={messages.accountReview.title}
        notificationsMessages={messages}
        accountRequestsContent={<>{viewing ? null : <RecoveryAccounts locale={localeParam} messages={messages} />}<RecoveryRequests locale={localeParam} messages={messages} requests={recoveryRequests} /><AccountRequestsPanel locale={localeParam} messages={messages} result={pendingRequests} /></>}
      />
    </AppShell>
  );
}
