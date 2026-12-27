import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TripDetailContent } from "@/components/admin/trip-pages";
import { DriverProfilePage } from "@/components/applications/pages";
import { FollowupLoading } from "@/components/followup/pages";
import { AppShell } from "@/components/layout/page-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";
import { TranslatedContent } from "@/components/i18n/translated-content";

/** Applications record pages: /trips/{driverId} (a Driver's live trip) and /drivers/{driverId} (the Driver's profile). */
export default async function ApplicationsRecordPage({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || (section !== "trips" && section !== "drivers") || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:applications", returnTo: `/${section}/${id}` });
  if (!hasPermission(user.role, section === "trips" ? "tracking:manage" : "drivers:view")) notFound();
  const messages = await getMessages(localeParam);

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="applications" activeApplicationsPage={section} user={user}>
      <TranslatedContent locale={localeParam}>
        <Suspense fallback={<FollowupLoading messages={messages} />}>
          {section === "trips"
            ? <TripDetailContent locale={localeParam} messages={messages} userId={id} />
            : <DriverProfilePage locale={localeParam} messages={messages} driverId={id} />}
        </Suspense>
      </TranslatedContent>
    </AppShell>
  );
}
