import { notFound, redirect } from "next/navigation";
import { AccountRequestsPanel } from "@/components/admin/account-requests-panel";
import { RecoveryRequests } from "@/components/admin/recovery-requests";
import { AnnouncementButton } from "@/components/admin/announcement-dialog";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { AppShell } from "@/components/layout/page-shell";
import { listRecoveryRequests } from "@/features/auth/recovery-server";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { listRegistrationRequests } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

export default async function NotificationsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const user = await requireUser(localeParam, { permission: "accounts:review", returnTo: "/notifications" });
  // Not for the Developer (user decision 2026-12-26), whose own page at this address is about the system only (clean-routes.ts).
  if (user.role === "developer") redirect("/users");
  const [messages, pendingRequests, recoveryRequests, feed] = await Promise.all([
    getMessages(localeParam),
    listRegistrationRequests(),
    listRecoveryRequests().catch(() => null),
    loadNotificationsPageFor(user).catch((error: unknown) => {
      reportNotificationError("page", error);
      return null;
    }),
  ]);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="notifications" user={user}>
      <TranslatedContent locale={localeParam}>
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
          headerAction={hasPermission(user.role, "announcements:send") ? <AnnouncementButton locale={localeParam} messages={messages} /> : null}
          accountRequestsContent={<>
            {/* Registration requests always first (user request 2026-12-27), then who asks for a password recovery code. */}
            <AccountRequestsPanel locale={localeParam} messages={messages} result={pendingRequests} />
            <RecoveryRequests locale={localeParam} messages={messages} requests={recoveryRequests} />
          </>}
        />
      </TranslatedContent>
    </AppShell>
  );
}
