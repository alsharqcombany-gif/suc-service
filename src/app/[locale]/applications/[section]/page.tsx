import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { GpsTrackingPage } from "@/components/admin/gps-tracking-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { DriversPage } from "@/components/applications/pages";
import { FollowupLoading } from "@/components/followup/pages";
import { SupportPage } from "@/components/support/support-page";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { getMessages } from "@/i18n/dictionaries";
import { isApplicationsPageKey, isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Applications Department pages (2026-12-22): Drivers, Trips (Drivers only), Notifications,
 * Communications and Support. The dashboard permission is checked here; every section checks its
 * own permission again on the server, and the data is limited to Drivers and their trips.
 */
export default async function ApplicationsSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { ticket, contact } = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  if (!isLocale(localeParam) || !isApplicationsPageKey(section)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:applications", returnTo: `/${section}` });
  const messages = await getMessages(localeParam);
  const title = messages.navigation.applicationsPages[section];

  let content: React.ReactNode;
  switch (section) {
    case "drivers":
      content = <Suspense fallback={<FollowupLoading messages={messages} />}><DriversPage locale={localeParam} messages={messages} /></Suspense>;
      break;
    case "trips":
      content = <GpsTrackingPage locale={localeParam} messages={messages} />;
      break;
    case "notifications": {
      const canRead = hasPermission(user.role, "notifications:operational");
      const feed = canRead ? await loadNotificationsPageFor(user).catch((error: unknown) => { reportNotificationError("applicationsPage", error); return null; }) : null;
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
          linkSection="applications"
        />
      );
      break;
    }
    case "communications":
      content = (
        <Suspense fallback={<CommunicationsLoading locale={localeParam} messages={messages} />}>
          <CommunicationsPage locale={localeParam} messages={messages} initialContactId={one(contact)} retryHref="/communications" />
        </Suspense>
      );
      break;
    case "support":
      content = <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={one(ticket)} />;
      break;
  }

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="applications" activeApplicationsPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        {content}
      </TranslatedContent>
    </AppShell>
  );
}
