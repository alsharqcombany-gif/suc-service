import { GpsTrackingWorkspace } from "@/components/admin/gps-tracking-workspace";
import { RoadIncidentsSection } from "@/components/delays/road-incidents-section";
import { StaleTripsSection } from "@/components/admin/stale-trips-section";
import { authorize } from "@/features/auth/session";
import { loadLiveTracking, reportTrackingError } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** Admin and Follow-up Trips: loads live field tracking on the server (`tracking:manage`), then the page refreshes it every 15 s. */
export async function GpsTrackingPage({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const auth = await authorize("tracking:manage");
  let initial = null;
  if (auth.ok) {
    try {
      initial = await loadLiveTracking();
    } catch (error) {
      reportTrackingError("livePage", error);
    }
  }
  return (
    <>
      {auth.ok ? <RoadIncidentsSection locale={locale} messages={messages} /> : null}
      {auth.ok ? <StaleTripsSection locale={locale} messages={messages} tripsPath="/trips" /> : null}
      <GpsTrackingWorkspace messages={messages} locale={locale} initial={initial} canView={auth.ok} tripsPath="/trips" />
    </>
  );
}
