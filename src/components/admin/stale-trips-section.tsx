import "server-only";
import { fill, formatters } from "@/components/fleet/format";
import { authorize } from "@/features/auth/session";
import { riyadhDateKey } from "@/features/reports/model";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { loadStaleTrips, reportTrackingError } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Trips still open long after they started (Admin, Follow-up: `tracking:manage`).
 * Shown so someone follows up with the driver; never closed automatically,
 * because a long trip can be real. Renders nothing when there are none (or
 * they could not be read: logged).
 */
export async function StaleTripsSection({ locale, messages, tripsPath }: Readonly<{ locale: Locale; messages: Messages; tripsPath: string }>) {
  const auth = await authorize("tracking:manage");
  if (!auth.ok) return null;
  let loaded: Awaited<ReturnType<typeof loadStaleTrips>>;
  try {
    loaded = await loadStaleTrips();
  } catch (error) {
    reportTrackingError("staleTripsSection", error);
    return null;
  }
  if (loaded.trips.length === 0) return null;
  const copy = messages.gpsTracking.staleTrips;
  const format = formatters(locale);
  return (
    <section className="panel span-all" aria-labelledby="stale-trips-title">
      <header className="panel-head compact">
        <div className="panel-title">
          <h2 id="stale-trips-title">{copy.title} <span className="status tone-warning no-dot">{loaded.total}</span></h2>
          <p>{fill(copy.description, { hours: TRACKING_CONFIG.staleTripHours })}</p>
        </div>
      </header>
      <ul className="admin-escalation-list">
        {loaded.trips.map((trip) => (
          <li key={trip.id}>
            <div>
              <strong>{trip.number !== null ? fill(copy.tripNumber, { number: trip.number }) : copy.trip} — <bdi>{trip.person}</bdi></strong>
              <small><bdi>{trip.origin ?? "—"}</bdi> → <bdi>{trip.destination ?? "—"}</bdi></small>
              <small>
                {fill(copy.started, { time: format.dateTime(trip.startedAt) })} · {trip.lastSeenAt ? fill(copy.lastSeen, { time: format.dateTime(trip.lastSeenAt) }) : copy.neverSeen}
              </small>
            </div>
            <a className="btn secondary sm" href={`${tripsPath}/${encodeURIComponent(trip.userId)}/history?month=${riyadhDateKey(Date.parse(trip.startedAt)).slice(0, 7)}&trip=${encodeURIComponent(trip.id)}`}>
              {copy.openHistory}
            </a>
          </li>
        ))}
      </ul>
      {loaded.total > loaded.trips.length ? <p className="hint">{fill(copy.more, { shown: loaded.trips.length, total: loaded.total })}</p> : null}
    </section>
  );
}
