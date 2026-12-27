import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/page-shell";
import { CardDetailPage, FleetLoading, WorkshopDetailPage } from "@/components/fleet/pages";
import { isUuid } from "@/features/maintenance/model";
import { requireUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** Maintenance card and workshop detail pages of the Maintenance Supervisor. */
export default async function SupervisorRecordPage({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || (section !== "maintenance-cards" && section !== "workshops") || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, {
    permission: "dashboard:supervisor",
    returnTo: `/${section}/${id}`,
  });
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="supervisor" activeSupervisorPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        <Suspense fallback={<FleetLoading messages={messages} />}>
          {section === "maintenance-cards"
            ? <CardDetailPage locale={localeParam} messages={messages} user={user} cardId={id} />
            : <WorkshopDetailPage locale={localeParam} messages={messages} user={user} workshopId={id} />}
        </Suspense>
      </TranslatedContent>
    </AppShell>
  );
}
