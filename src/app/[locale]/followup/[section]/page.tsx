import { notFound } from "next/navigation";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { getDirection, isFollowupPageKey, isLocale } from "@/i18n/config";

export default async function FollowupSectionPage({ params }: { params: Promise<{ locale: string; section: string }> }) {
  const { locale: localeParam, section } = await params;
  if (!isLocale(localeParam) || !isFollowupPageKey(section)) notFound();

  const user = await requireUser(localeParam, {
    permission: "dashboard:followup",
    returnTo: `/${localeParam}/followup/${section}`,
  });
  const messages = await getMessages(localeParam);
  const title = messages.navigation.followupPages[section];

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="followup" activeFollowupPage={section} user={user}>
      {section === "notifications" ? (
        <NotificationsTabs
          direction={getDirection(localeParam)}
          tabListLabel={title}
          operationalLabel={messages.notificationsCenter.operationalTitle}
          urgentLabel={messages.notificationsCenter.urgentLabel}
          accountRequestsLabel={messages.accountReview.title}
          notificationsMessages={messages}
          showAccounts={false}
          showSampleEvents={false}
          title={title}
          description={messages.dashboard.noDataDescription}
        />
      ) : section === "trips" || section === "saved" || section === "communications" || section === "support" ? (
        <AdminSectionPage title={title} section={section} locale={localeParam} messages={messages} />
      ) : (
        <>
          <DashboardHeader title={title} description={messages.dashboard.noDataDescription} messages={messages} showControls={false} showHeaderImage={false} />
          <article className="panel span-all">
            <div className="empty-state centered">
              <strong>{messages.dashboard.noDataTitle}</strong>
              <p>{messages.dashboard.noDataDescription}</p>
            </div>
          </article>
        </>
      )}
    </AppShell>
  );
}
