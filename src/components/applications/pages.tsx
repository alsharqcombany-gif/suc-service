import "server-only";
import type { ContentText } from "@/features/translation/model";
import { getContentText } from "@/features/translation/server";
import Link from "next/link";
import { fill, formatters } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { RoadIncidentsSection } from "@/components/delays/road-incidents-section";
import { StaleTripsSection } from "@/components/admin/stale-trips-section";
import { DriverTasksCard } from "@/components/applications/driver-tasks-card";
import { DriversDirectory } from "@/components/applications/drivers-directory";
import { listMyAssignments, reportAssignmentError } from "@/features/assignments/server";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { DRIVER_STATUS_TONE, tripKm, type DriverTrip } from "@/features/drivers/model";
import { loadDriverDirectory, loadDriverProfile, reportDriverError } from "@/features/drivers/server";
import { riyadhDateKey } from "@/features/reports/model";
import { TRIP_PURPOSES, type TripPurpose } from "@/features/trips/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Applications Department pages (قسم التطبيقات, user request 2026-12-22): its dashboard, the
 * Drivers directory and one Driver's profile. Each authorizes `drivers:view` on the server; the
 * data layer only ever reads Driver accounts and trips whose `traveler_role` is `driver`.
 */

type Base = Readonly<{ locale: Locale; messages: Messages }>;

const isTripPurpose = (value: string): value is TripPurpose => (TRIP_PURPOSES as readonly string[]).includes(value);

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

/** A trip of the movement history (ended), or the live trip page (under way): always that exact trip. */
function tripHref(trip: Pick<DriverTrip, "id" | "driverId" | "endedAt" | "startedAt">): string {
  const base = `/trips/${encodeURIComponent(trip.driverId)}`;
  if (!trip.endedAt) return base;
  const month = trip.startedAt ? `month=${riyadhDateKey(Date.parse(trip.startedAt)).slice(0, 7)}&` : "";
  return `${base}/history?${month}trip=${encodeURIComponent(trip.id)}`;
}

/** "From ← to" in the reader's direction; a trip started outside every known zone begins at "Start point", as the Driver sees it. */
function routeLine(trip: Pick<DriverTrip, "origin" | "destination">, messages: Messages, tx: ContentText): string {
  const copy = messages.driver.trips;
  return fill(copy.route, { from: tx(trip.origin) ?? copy.startPoint, to: tx(trip.destination) ?? "—" });
}

async function loadDirectory(withPhones = false) {
  const auth = await authorize("drivers:view");
  if (!auth.ok) return null;
  try {
    return await loadDriverDirectory({ withPhones });
  } catch (error) {
    reportDriverError("directory", error);
    return null;
  }
}

export async function ApplicationsDashboardPage({ locale, messages }: Base) {
  const copy = messages.applications.dashboard;
  const roleName = messages.navigation.roles.applications;
  const format = formatters(locale);
  const data = await loadDirectory();
  const tx = await getContentText(locale, data);
  const totals = data?.totals ?? null;
  const value = (n: number | undefined) => (n === undefined ? "—" : format.number(n));
  const metrics = [
    { key: "drivers", label: copy.metrics.drivers, value: value(totals?.drivers), note: copy.metrics.driversNote },
    { key: "on-trip", label: copy.metrics.onTrip, value: value(totals?.onTrip), note: copy.metrics.onTripNote },
    { key: "available", label: copy.metrics.available, value: value(totals?.available), note: copy.metrics.availableNote },
    { key: "today", label: copy.metrics.tripsToday, value: value(totals?.tripsToday), note: copy.metrics.tripsTodayNote },
    { key: "completed", label: copy.metrics.completedToday, value: value(totals?.completedToday), note: copy.metrics.completedTodayNote },
    { key: "distance", label: copy.metrics.distance, value: totals ? fill(copy.metrics.km, { km: format.number(totals.kmToday) }) : "—", note: copy.metrics.distanceNote },
  ];
  const ongoing = (data?.drivers ?? []).filter((driver) => driver.currentTrip);
  // Relative times are only shown with data, from the moment it was read.
  const now = data ? Date.parse(data.generatedAt) : 0;

  return (
    <TranslatedContent locale={locale}>
      <>
        <DashboardHeader title={roleName} description={copy.description} messages={messages} filters={null} notificationsHref="/notifications" />
        <section className="metrics" aria-label={copy.summaryLabel}>
          {metrics.map((metric) => (
            <article className="metric" key={metric.key}>
              <div className="metric-head"><span>{metric.label}</span><Dots /></div>
              <div className="metric-bottom">
                <span className="metric-note">{metric.note}</span>
                <strong className="metric-value">{metric.value}</strong>
              </div>
            </article>
          ))}
        </section>
        <section className="content-grid" aria-label={roleName}>
          <RoadIncidentsSection locale={locale} messages={messages} />
          <StaleTripsSection locale={locale} messages={messages} tripsPath="/trips" />
          <Card as="article" titleId="apps-ongoing-title" title={copy.ongoingTitle} description={copy.ongoingDescription}
            actions={<Link className="btn secondary sm" href="/trips">{copy.openTrips}</Link>} aria-labelledby="apps-ongoing-title">
            {data === null ? <p className="notice tone-warning" role="status">{messages.applications.drivers.loadError}</p>
              : ongoing.length === 0 ? <p className="empty-state">{copy.noOngoing}</p> : (
              <div className="row-list">
                {ongoing.map((driver) => (
                  <Link className="row-item" key={driver.id} href={`/trips/${driver.id}`}>
                    <div className="row-text">
                      <strong><bdi>{driver.name}</bdi></strong>
                      <small><bdi>{tx(driver.currentTrip?.destination) ?? "—"}</bdi>{driver.currentTrip?.vehicle ? ` · ${driver.currentTrip.vehicle}` : ""}</small>
                      <small>{[tx(driver.branch), driver.currentTrip?.startedAt ? format.ago(driver.currentTrip.startedAt, now) : null].filter(Boolean).join(" · ")}</small>
                    </div>
                    <span className={`status sm ${DRIVER_STATUS_TONE.onTrip}`}>{messages.applications.drivers.statuses.onTrip}</span>
                  </Link>
                ))}
              </div>
            )}
          </Card>
          <Card as="article" titleId="apps-activity-title" title={copy.activityTitle} description={copy.activityDescription} aria-labelledby="apps-activity-title">
            {data === null ? <p className="notice tone-warning" role="status">{messages.applications.drivers.loadError}</p>
              : data.activity.length === 0 ? <p className="empty-state">{copy.noActivity}</p> : (
              <div className="row-list">
                {data.activity.map((event) => {
                  const driver = data.drivers.find((candidate) => candidate.id === event.trip.driverId);
                  return (
                    <Link className="row-item" key={event.key} href={event.kind === "started" && !event.trip.endedAt ? `/trips/${event.trip.driverId}` : tripHref(event.trip)}>
                      <div className="row-text">
                        <strong><bdi>{driver?.name ?? "—"}</bdi> {event.kind === "started" ? copy.started : copy.ended}</strong>
                        <small>{routeLine(event.trip, messages, tx)}{event.trip.vehicle ? ` · ${event.trip.vehicle}` : ""}</small>
                      </div>
                      <small className="cell-muted">{format.ago(event.at, now)}</small>
                    </Link>
                  );
                })}
              </div>
            )}
          </Card>
        </section>
      </>
    </TranslatedContent>
  );
}

export async function DriversPage({ locale, messages }: Base) {
  const data = await loadDirectory(true);
  return (
    <TranslatedContent locale={locale}>
      <>
        <DashboardHeader title={messages.navigation.applicationsPages.drivers} description={messages.applications.drivers.description} messages={messages} showControls={false} showHeaderImage={false} />
        <section className="content-grid">
          {data === null
            ? <Card as="article" span><p className="notice tone-warning" role="alert">{messages.applications.drivers.loadError}</p></Card>
            : <DriversDirectory locale={locale} messages={messages} drivers={data.drivers} />}
        </section>
      </>
    </TranslatedContent>
  );
}

export async function DriverProfilePage({ locale, messages, driverId }: Base & Readonly<{ driverId: string }>) {
  const copy = messages.applications.profile;
  const statuses = messages.applications.drivers.statuses;
  const purposes = messages.driver.trips.purposes;
  const format = formatters(locale);
  const auth = await authorize("drivers:view");
  let profile = null;
  let failed = false;
  if (auth.ok) {
    try {
      profile = await loadDriverProfile(driverId);
    } catch (error) {
      reportDriverError("profile", error);
      failed = true;
    }
  }
  if (!profile) {
    return (
      <TranslatedContent locale={locale}>
        <Card as="article" span><div className="empty-state centered" role={failed ? "alert" : undefined}>
          <strong>{failed ? copy.loadError : copy.notFoundTitle}</strong>
          {failed ? null : <p>{copy.notFoundDescription}</p>}
          <Link className="btn secondary" href="/drivers">{copy.back}</Link>
        </div></Card>
      </TranslatedContent>
    );
  }
  const { driver, trips } = profile;
  const tx = await getContentText(locale, profile);
  // Only after the account is known to be a Driver; the rest of the profile shows without them.
  const tasks = await listMyAssignments(driver.id).catch((error: unknown) => { reportAssignmentError("driverProfile", error); return null; });
  const canMessage = auth.ok && !driver.suspended && hasPermission(auth.user.role, "communications:manage");
  const current = driver.currentTrip;
  return (
    <TranslatedContent locale={locale}>
      <>
        <DashboardHeader title={driver.name} description={fill(copy.todayLine, { trips: format.number(driver.tripsToday), completed: format.number(driver.completedToday), km: format.number(driver.kmToday) })} messages={messages} showControls={false} showHeaderImage={false}
          action={<>
            <Link className="btn secondary" href="/drivers">{copy.back}</Link>
            {canMessage ? <Link className="btn primary" href={`/communications?contact=${encodeURIComponent(driver.id)}`}>{copy.message}</Link> : null}
          </>} />
        <section className="content-grid">
          <Card as="article" titleId="driver-contact-title" title={copy.contact} aria-labelledby="driver-contact-title"
            actions={<span className={`status sm ${DRIVER_STATUS_TONE[driver.status]}`}>{statuses[driver.status]}</span>}>
            <dl className="info-grid">
              <div><dt>{copy.branch}</dt><dd>{tx(driver.branch) ?? "—"}</dd></div>
              <div><dt>{copy.phone}</dt><dd>{driver.phone ? <bdi dir="ltr">{driver.phone}</bdi> : "—"}</dd></div>
              <div className="info-grid-wide"><dt>{copy.email}</dt><dd>{profile.email ? <bdi dir="ltr">{profile.email}</bdi> : "—"}</dd></div>
            </dl>
          </Card>
          <Card as="article" titleId="driver-current-trip-title" title={copy.currentTrip} aria-labelledby="driver-current-trip-title"
            actions={<Link className="btn secondary sm" href={`/trips/${driver.id}/history`}>{copy.history}</Link>}>
            {current ? (
              <div className="row-list">
                <div className="row-item">
                  <div className="row-text">
                    <strong>{current.number !== null ? fill(copy.tripNumber, { number: current.number }) : copy.trip}</strong>
                    <small>{routeLine(current, messages, tx)}</small>
                    <small>{[current.vehicle ?? copy.noVehicle, format.dateTime(current.startedAt)].join(" · ")}</small>
                  </div>
                  <Link className="btn primary sm" href={`/trips/${driver.id}`}>{copy.track}</Link>
                </div>
              </div>
            ) : <p className="empty-state">{copy.noCurrent}</p>}
          </Card>
          <DriverTasksCard locale={locale} messages={messages} driverId={driver.id} tasks={tasks} generatedAt={profile.generatedAt} />
          <Card as="article" kind="page" span titleId="driver-trips-title" title={copy.tripsTitle} description={copy.tripsDescription} aria-labelledby="driver-trips-title">
            {trips.length === 0 ? <p className="empty-state">{copy.noTrips}</p> : (
              <div className="row-list">
                {trips.map((trip) => {
                  const km = tripKm(trip);
                  return (
                    <Link className="row-item" key={trip.id} href={tripHref(trip)}>
                      <div className="row-text">
                        <strong>{trip.number !== null ? fill(copy.tripNumber, { number: trip.number }) : copy.trip} · {trip.vehicle ?? copy.noVehicle}</strong>
                        <small>{routeLine(trip, messages, tx)}{trip.purpose && isTripPurpose(trip.purpose) ? ` · ${purposes[trip.purpose]}` : ""}</small>
                        <small>
                          {format.dateTime(trip.startedAt)}{trip.endedAt ? ` → ${format.dateTime(trip.endedAt)}` : ""}
                          {trip.startKm !== null ? ` · ${fill(copy.odometer, { start: format.number(trip.startKm), end: trip.endKm !== null ? format.number(trip.endKm) : "—" })}` : ""}
                          {trip.closeReason === "monitoring" || trip.closeReason === "auto" ? ` · ${copy.closedBy[trip.closeReason]}` : ""}
                        </small>
                      </div>
                      <span className={`status sm ${trip.endedAt ? "tone-success" : "tone-info"}`}>{trip.endedAt ? (km !== null ? fill(copy.distance, { km: format.number(km) }) : "—") : copy.inProgress}</span>
                    </Link>
                  );
                })}
              </div>
            )}
            {profile.limited ? <p className="hint">{fill(copy.limited, { count: trips.length })}</p> : null}
          </Card>
        </section>
      </>
    </TranslatedContent>
  );
}
