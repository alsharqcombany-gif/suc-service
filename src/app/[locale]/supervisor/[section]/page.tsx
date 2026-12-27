import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { SupportPage } from "@/components/support/support-page";
import { AppShell } from "@/components/layout/page-shell";
import { CardsPage, FleetLoading, MyTripsPage, WorkshopsPage } from "@/components/fleet/pages";
import { SupervisorAccountPage } from "@/components/wallet/supervisor-account-page";
import { InventoryLoading, InventoryPage } from "@/components/inventory/inventory-page";
import { requireUser } from "@/features/auth/session";
import { canReadFeed, loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale, isSupervisorPageKey } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

export default async function SupervisorSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { ticket, contact, entry, fault } = await searchParams;
  if (!isLocale(localeParam) || !isSupervisorPageKey(section)) notFound();

  const user = await requireUser(localeParam, {
    permission: "dashboard:supervisor",
    returnTo: `/${section}`,
  });
  const messages = await getMessages(localeParam);
  const title = messages.navigation.supervisorPages[section];
  const canReadNotifications = section === "notifications" && user.role !== null && canReadFeed(user.role);
  const feed = canReadNotifications && user.role
    ? await loadNotificationsPageFor({ id: user.id, role: user.role }).catch((error: unknown) => { reportNotificationError("supervisorPage", error); return null; })
    : null;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="supervisor" activeSupervisorPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        {section === "communications" ? (
          <Suspense fallback={<CommunicationsLoading locale={localeParam} messages={messages} />}>
            <CommunicationsPage locale={localeParam} messages={messages} initialContactId={typeof contact === "string" ? contact : undefined} retryHref={`/communications`} />
          </Suspense>
        ) : section === "maintenance-cards" ? (
          <Suspense fallback={<FleetLoading messages={messages} />}>
            <CardsPage locale={localeParam} messages={messages} user={user} faultId={typeof fault === "string" ? fault : null} />
          </Suspense>
        ) : section === "workshops" ? (
          <Suspense fallback={<FleetLoading messages={messages} />}>
            <WorkshopsPage locale={localeParam} messages={messages} user={user} />
          </Suspense>
        ) : section === "bank-account" ? (
          <Suspense fallback={<FleetLoading messages={messages} />}>
            <SupervisorAccountPage locale={localeParam} messages={messages} user={user} highlight={typeof entry === "string" ? entry : null} />
          </Suspense>
        ) : section === "inventory" ? (
          <Suspense fallback={<InventoryLoading title={title} messages={messages} />}>
            <InventoryPage locale={localeParam} messages={messages} user={user} />
          </Suspense>
        ) : section === "trips" ? (
          <Suspense fallback={<FleetLoading messages={messages} />}>
            <MyTripsPage locale={localeParam} messages={messages} user={user} />
          </Suspense>
        ) : section === "support" ? (
          <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={typeof ticket === "string" ? ticket : undefined} />
        ) : (
          <NotificationsTabs
            locale={localeParam}
            initialFeed={feed}
            viewerId={user.id}
            initialFeedFailed={canReadNotifications && feed === null}
            tabListLabel={title}
            operationalLabel={messages.notificationsCenter.operationalTitle}
            urgentLabel={messages.notificationsCenter.urgentLabel}
            accountRequestsLabel={messages.accountReview.title}
            notificationsMessages={messages}
            showAccounts={false}
            title={title}
            description={messages.supervisor.notificationsDescription}
            linkSection="supervisor"
          />
        )}
      </TranslatedContent>
    </AppShell>
  );
}
