import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { AdminSectionPage } from "@/components/admin/admin-section-page";
import { SupportPage } from "@/components/support/support-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AppShell } from "@/components/layout/app-shell";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { getDirection, isFollowupPageKey, isLocale } from "@/i18n/config";

export default async function FollowupSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { ticket } = await searchParams;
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
          locale={localeParam}
          initialFeed={null}
          tabListLabel={title}
          operationalLabel={messages.notificationsCenter.operationalTitle}
          urgentLabel={messages.notificationsCenter.urgentLabel}
          accountRequestsLabel={messages.accountReview.title}
          notificationsMessages={messages}
          showAccounts={false}
          title={title}
          description={messages.dashboard.noDataDescription}
        />
      ) : section === "communications" ? (
        <Suspense fallback={<CommunicationsLoading locale={localeParam} messages={messages} />}>
          <CommunicationsPage locale={localeParam} messages={messages} retryHref={`/${localeParam}/followup/communications`} />
        </Suspense>
      ) : section === "support" ? (
        <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={typeof ticket === "string" ? ticket : undefined} />
      ) : section === "trips" || section === "saved" ? (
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
