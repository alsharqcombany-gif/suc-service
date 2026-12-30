import { fieldPageTitle } from "@/components/layout/field-page-title";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { AppShell } from "@/components/layout/page-shell";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { MyTripsPage } from "@/components/fleet/pages";
import { DriverVehicleView } from "@/components/driver/driver-vehicle";
import { loadDriverVehicle } from "@/features/driver/server";
import { reportTripsError } from "@/features/trips/server";
import { WorkerWorkContent } from "@/components/worker/worker-work-content";
import { ExcellencePage } from "@/components/excellence/excellence-page";
import { NotificationsTabs } from "@/components/admin/notifications-tabs";
import { canReadFeed, loadNotificationsPageFor, reportNotificationError } from "@/features/notifications/server";
import { hasPermission } from "@/features/auth/permissions";
import { fieldNavigation, FIELD_PAGE_KEYS, type FieldPageKey } from "@/features/field/dashboard";
import { getRoleHomePath } from "@/features/auth/routes";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { isFieldRole } from "@/lib/roles";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

export default async function FieldSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeValue, section } = await params;
  const query = await searchParams;
  // Driver: /trips?task={id} pre-selects an assigned task to start its trip (the server re-checks the task).
  const taskId = typeof query.task === "string" && /^[0-9a-f-]{36}$/i.test(query.task) ? query.task.toLowerCase() : undefined;
  // My work: /work?work={id} (a search result, a decision) shows that task, however old.
  const workId = typeof query.work === "string" && /^[0-9a-f-]{36}$/i.test(query.work) ? query.work.toLowerCase() : undefined;
  // The same for a trip, /work?trip={id}.
  const tripId = typeof query.trip === "string" && /^[0-9a-f-]{36}$/i.test(query.trip) ? query.trip.toLowerCase() : undefined;
  // Communications: /communications?contact={id} opens that conversation (the server and database re-check the contact).
  const contactId = typeof query.contact === "string" ? query.contact : undefined;
  if (!isLocale(localeValue) || !FIELD_PAGE_KEYS.includes(section as FieldPageKey)) notFound();
  const page = section as FieldPageKey;
  if (page === "dashboard" || page === "support") notFound();

  const user = await requireUser(localeValue);
  if (!isFieldRole(user.role)) redirect(getRoleHomePath(localeValue, user.role));
  if (!fieldNavigation(user.role, user.role).includes(page)) {
    // The Worker's trips are part of "My work" (user request 2026-12-30); older links still say /trips.
    redirect(page === "trips" && hasPermission(user.role, "work:submit") && hasPermission(user.role, "trips:own") ? "/work" : getRoleHomePath(localeValue, user.role));
  }
  const messages = await getMessages(localeValue);
  const title = fieldPageTitle(messages, page, user.role);
  // Worker and Driver notifications (2026-12-09): notifications addressed to them, e.g. assigned tasks.
  const canReadNotifications = page === "notifications" && user.role !== null && canReadFeed(user.role);
  // Driver vehicle page (2026-12-10): undefined = loading failed.
  const vehicle = page === "vehicle" && hasPermission(user.role, "trips:own")
    ? await loadDriverVehicle({ id: user.id, unrestricted: false }, user.branchId).catch((error: unknown) => { reportTripsError("driverVehicle", error); return undefined; })
    : undefined;
  const feed = canReadNotifications && user.role
    ? await loadNotificationsPageFor({ id: user.id, role: user.role }).catch((error: unknown) => { reportNotificationError("fieldPage", error); return null; })
    : null;

  return (
    <AppShell locale={localeValue} messages={messages} activeRole={user.role} activeFieldPage={page} user={user}>
      <TranslatedContent locale={localeValue}>
        {page === "communications" ? (
          // Communications (user request 2026-12-17): the shared workspace; reach is limited to the caller's branch by the database.
          <Suspense fallback={<CommunicationsLoading locale={localeValue} messages={messages} />}>
            <CommunicationsPage locale={localeValue} messages={messages} initialContactId={contactId} retryHref="/communications" />
          </Suspense>
        ) : page === "work" ? (
          // My work: renders its own header with the add-task button.
          <WorkerWorkContent locale={localeValue} messages={messages} userId={user.id} role={user.role} branchId={user.branchId} focusId={workId} focusTripId={tripId} />
        ) : page === "excellence" ? (
          // لوحة التميز والتقييم (2026-12-09): replaces the empty "نقاط التميز والتقييم" page at the same route.
          <ExcellencePage locale={localeValue} messages={messages} user={user} />
        ) : page === "trips" && hasPermission(user.role, "trips:own") ? (
          // Driver trips (2026-12-10): the shared My Trips page, with the start/end form with odometer.
          <MyTripsPage locale={localeValue} messages={messages} user={user} taskId={taskId} />
        ) : page === "vehicle" && hasPermission(user.role, "trips:own") ? (
          <DriverVehicleView locale={localeValue} messages={messages} vehicle={vehicle} />
        ) : canReadNotifications ? (
          <NotificationsTabs
            locale={localeValue}
            initialFeed={feed}
            viewerId={user.id}
            initialFeedFailed={feed === null}
            tabListLabel={title}
            operationalLabel={messages.notificationsCenter.operationalTitle}
            urgentLabel={messages.notificationsCenter.urgentLabel}
            accountRequestsLabel={messages.accountReview.title}
            notificationsMessages={messages}
            showAccounts={false}
            title={title}
            description={messages.assignments.notificationsDescription}
            linkSection="field"
          />
        ) : (
          <>
            <DashboardHeader title={title} description={messages.dashboard.noDataDescription} messages={messages} showControls={false} showHeaderImage={false} />
            <Card aria-labelledby="field-empty-title"><div className="empty-state centered">
                <strong id="field-empty-title">{messages.dashboard.noDataTitle}</strong>
                <p>{messages.dashboard.noDataDescription}</p>
              </div></Card>
          </>
        )}
      </TranslatedContent>
    </AppShell>
  );
}
