import "server-only";
import { getContentText } from "@/features/translation/server";
import { fill, formatters } from "@/components/fleet/format";
import { authorize } from "@/features/auth/session";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import { CloseTripButton } from "@/components/admin/close-trip-button";
import { riyadhDateKey } from "@/features/reports/model";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { loadStaleTrips, reportTrackingError } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Trips still open long after they started (Admin, Follow-up, Applications: `tracking:manage`),
 * of the travelers the reader monitors (`travelerRolesFor`, 2026-12-22).
 * Shown so someone follows up with the driver; Follow-up may close them
 * (`trips:close`), and the database closes a trip at 5 hours (user decision
 * 2026-12-20). Renders nothing when there are none (or
 * they could not be read: logged).
 */
export async function StaleTripsSection({ locale, messages, tripsPath }: Readonly<{ locale: Locale; messages: Messages; tripsPath: string }>) {
  const auth = await authorize("tracking:manage");
  if (!auth.ok) return null;
  let loaded: Awaited<ReturnType<typeof loadStaleTrips>>;
  try {
    loaded = await loadStaleTrips(travelerRolesFor(auth.user.role));
  } catch (error) {
    reportTrackingError("staleTripsSection", error);
    return null;
  }
  if (loaded.trips.length === 0) return null;
  const tx = await getContentText(locale, loaded.trips);
  const copy = messages.gpsTracking.staleTrips;
  const format = formatters(locale);
  const canClose = hasPermission(auth.user.role, "trips:close");
  return (
    <TranslatedContent locale={locale}>
      <Card span compact titleId="stale-trips-title" title={<>{copy.title}<span className="status tone-warning no-dot">{loaded.total}</span></>} description={fill(copy.description, { hours: TRACKING_CONFIG.staleTripHours, auto: TRACKING_CONFIG.autoCloseTripHours })} aria-labelledby="stale-trips-title"><ul className="admin-escalation-list">
          {loaded.trips.map((trip) => (
            <li key={trip.id}>
              <div>
                <strong>{trip.number !== null ? fill(copy.tripNumber, { number: trip.number }) : copy.trip} — <bdi>{trip.person}</bdi></strong>
                <small>{fill(messages.driver.trips.route, { from: tx(trip.origin) ?? messages.driver.trips.startPoint, to: tx(trip.destination) ?? "—" })}</small>
                <small>
                  {fill(copy.started, { time: format.dateTime(trip.startedAt) })} · {trip.lastSeenAt ? fill(copy.lastSeen, { time: format.dateTime(trip.lastSeenAt) }) : copy.neverSeen}
                </small>
              </div>
              <span className="assignment-actions">
              {canClose ? <CloseTripButton messages={messages} tripId={trip.id} /> : null}
              <a className="btn secondary sm" href={`${tripsPath}/${encodeURIComponent(trip.userId)}/history?month=${riyadhDateKey(Date.parse(trip.startedAt)).slice(0, 7)}&trip=${encodeURIComponent(trip.id)}`}>
                {copy.openHistory}
              </a>
              </span>
            </li>
          ))}
        </ul>{loaded.total > loaded.trips.length ? <p className="hint">{fill(copy.more, { shown: loaded.trips.length, total: loaded.total })}</p> : null}</Card>
    </TranslatedContent>
  );
}
