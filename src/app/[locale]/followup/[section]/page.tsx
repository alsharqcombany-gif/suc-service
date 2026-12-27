import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { GpsTrackingPage } from "@/components/admin/gps-tracking-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { CentersPage, FollowupLoading, SavedPage, VehiclesPage, WorkerReviewPage } from "@/components/followup/pages";
import { SupportPage } from "@/components/support/support-page";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { getMessages } from "@/i18n/dictionaries";
import { isFollowupPageKey, isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

export default async function FollowupSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { ticket, contact, view } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (!isLocale(localeParam) || !isFollowupPageKey(section)) notFound();

  const user = await requireUser(localeParam, {
    permission: "dashboard:followup",
    returnTo: `/${section}`,
  });
  const messages = await getMessages(localeParam);
  const title = messages.navigation.followupPages[section];
  const base = { locale: localeParam, messages, user };

  let content: React.ReactNode;
  switch (section) {
    case "notifications": {
      const canRead = hasPermission(user.role, "notifications:operational");
      const feed = canRead ? await loadNotificationsPageFor(user).catch((error: unknown) => { reportNotificationError("followupPage", error); return null; }) : null;
      content = (
        <NotificationsTabs
          locale={localeParam}
          initialFeed={feed}
          viewerId={user.id}
          initialFeedFailed={canRead && feed === null}
          tabListLabel={title}
          operationalLabel={messages.notificationsCenter.operationalTitle}
          urgentLabel={messages.notificationsCenter.urgentLabel}
          accountRequestsLabel={messages.accountReview.title}
          notificationsMessages={messages}
          showAccounts={false}
          title={title}
          linkSection="followup"
        />
      );
      break;
    }
    case "communications":
      content = (
        <Suspense fallback={<CommunicationsLoading locale={localeParam} messages={messages} />}>
          <CommunicationsPage locale={localeParam} messages={messages} initialContactId={one(contact)} retryHref={`/communications`} />
        </Suspense>
      );
      break;
    case "support":
      content = <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={one(ticket)} />;
      break;
    case "trips":
      content = <GpsTrackingPage locale={localeParam} messages={messages} />;
      break;
    case "vehicles":
      content = <Suspense fallback={<FollowupLoading messages={messages} />}><VehiclesPage {...base} view={one(view)} /></Suspense>;
      break;
    case "maintenance-centers":
      content = <Suspense fallback={<FollowupLoading messages={messages} />}><CentersPage {...base} /></Suspense>;
      break;
    case "saved":
      content = <Suspense fallback={<FollowupLoading messages={messages} />}><SavedPage {...base} /></Suspense>;
      break;
    case "worker-evaluation":
      content = <Suspense fallback={<FollowupLoading messages={messages} />}><WorkerReviewPage {...base} /></Suspense>;
      break;
  }

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="followup" activeFollowupPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        {content}
      </TranslatedContent>
    </AppShell>
  );
}
