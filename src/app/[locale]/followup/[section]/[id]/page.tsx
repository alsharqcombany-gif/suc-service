import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TripDetailContent } from "@/components/admin/trip-pages";
import { CenterDetailPage, FollowupLoading, MonitorCardPage, VehicleDetailPage, WorkerJobsPage } from "@/components/followup/pages";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale, type FollowupPageKey } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** Record pages: the section each opens from (`cards` belong to Vehicles). */
const DETAIL_SECTIONS: Readonly<Record<string, FollowupPageKey>> = {
  vehicles: "vehicles",
  cards: "vehicles",
  "maintenance-centers": "maintenance-centers",
  trips: "trips",
  "worker-evaluation": "worker-evaluation",
};

/** Follow-up record pages: vehicle, maintenance card, maintenance center, trip detail, and one worker's jobs. */
export default async function FollowupRecordPage({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  const active = DETAIL_SECTIONS[section];
  if (!isLocale(localeParam) || !active || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:followup", returnTo: `/${section}/${id}` });
  if (section === "trips" && !hasPermission(user.role, "tracking:manage")) notFound();
  const messages = await getMessages(localeParam);
  const base = { locale: localeParam, messages, user };

  const content = section === "trips"
    ? <TripDetailContent locale={localeParam} messages={messages} userId={id} />
    : section === "vehicles" ? <VehicleDetailPage {...base} vehicleId={id} />
    : section === "cards" ? <MonitorCardPage {...base} cardId={id} />
    : section === "maintenance-centers" ? <CenterDetailPage {...base} centerId={id} />
    : <WorkerJobsPage {...base} workerId={id} />;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="followup" activeFollowupPage={active} user={user}>
      <TranslatedContent locale={localeParam}>
        <Suspense fallback={<FollowupLoading messages={messages} />}>{content}</Suspense>
      </TranslatedContent>
    </AppShell>
  );
}
