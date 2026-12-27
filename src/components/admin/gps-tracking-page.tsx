import { GpsTrackingWorkspace } from "@/components/admin/gps-tracking-workspace";
import { RoadIncidentsSection } from "@/components/delays/road-incidents-section";
import { StaleTripsSection } from "@/components/admin/stale-trips-section";
import { authorize } from "@/features/auth/session";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import { loadLiveTracking, reportTrackingError } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Admin, Follow-up and Applications Trips: loads live field tracking on the server (`tracking:manage`), then the
 * page refreshes it every 15 s. Only the reader's travelers are listed (2026-12-22); geofences are edited only
 * with `tracking:geofences`.
 */
export async function GpsTrackingPage({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const auth = await authorize("tracking:manage");
  let initial = null;
  if (auth.ok) {
    try {
      initial = await loadLiveTracking(travelerRolesFor(auth.user.role));
    } catch (error) {
      reportTrackingError("livePage", error);
    }
  }
  return (
    <TranslatedContent locale={locale}>
      <>
        <h1 className="sr-only">{messages.navigation.adminPages.trips}</h1>
        {auth.ok ? <RoadIncidentsSection locale={locale} messages={messages} /> : null}
        {auth.ok ? <StaleTripsSection locale={locale} messages={messages} tripsPath="/trips" /> : null}
        <GpsTrackingWorkspace messages={messages} locale={locale} initial={initial} canView={auth.ok} tripsPath="/trips" canEditZones={auth.ok && hasPermission(auth.user.role, "tracking:geofences")} />
      </>
    </TranslatedContent>
  );
}
