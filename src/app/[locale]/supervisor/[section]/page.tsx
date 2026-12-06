import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CommunicationsLoading, CommunicationsPage } from "@/components/admin/communications-page";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { SupportPage } from "@/components/support/support-page";
import { AppShell } from "@/components/layout/app-shell";
import { CardsPage, FleetLoading, MyTripsPage, WorkshopsPage } from "@/components/fleet/pages";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale, isSupervisorPageKey } from "@/i18n/config";

export default async function SupervisorSectionPage({ params, searchParams }: { params: Promise<{ locale: string; section: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam, section } = await params;
  const { ticket } = await searchParams;
  if (!isLocale(localeParam) || !isSupervisorPageKey(section)) notFound();

  const user = await requireUser(localeParam, {
    permission: "dashboard:supervisor",
    returnTo: `/${localeParam}/supervisor/${section}`,
  });
  const messages = await getMessages(localeParam);
  const title = messages.navigation.supervisorPages[section];

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="supervisor" activeSupervisorPage={section} user={user}>
      {section === "communications" ? (
        <Suspense fallback={<CommunicationsLoading locale={localeParam} messages={messages} />}>
          <CommunicationsPage locale={localeParam} messages={messages} retryHref={`/${localeParam}/supervisor/communications`} />
        </Suspense>
      ) : section === "maintenance-cards" ? (
        <Suspense fallback={<FleetLoading messages={messages} />}>
          <CardsPage locale={localeParam} messages={messages} user={user} />
        </Suspense>
      ) : section === "workshops" ? (
        <Suspense fallback={<FleetLoading messages={messages} />}>
          <WorkshopsPage locale={localeParam} messages={messages} user={user} />
        </Suspense>
      ) : section === "trips" ? (
        <Suspense fallback={<FleetLoading messages={messages} />}>
          <MyTripsPage locale={localeParam} messages={messages} user={user} />
        </Suspense>
      ) : section === "support" ? (
        <SupportPage locale={localeParam} messages={messages} user={user} title={title} initialTicketId={typeof ticket === "string" ? ticket : undefined} />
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
