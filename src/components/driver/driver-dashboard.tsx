"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import type { DriverSummary } from "@/features/driver/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DriverAddTripButton } from "./driver-start-trip";
import { TripLines } from "./driver-trips";

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

/**
 * Driver dashboard (2026-12-10): live trip summary from the Driver's own trips
 * and assigned tasks, the tasks assigned to them (with "Start trip" for tasks
 * that carry a vehicle), the ongoing trip, and the latest completed trips.
 * "Add trip" opens the start-trip form in a dialog here. `summary` and
 * `tripsData` are null when loading failed (values show as dashes).
 */
export function DriverDashboard({ locale, messages, summary, tripsData, assignedPanel }: Readonly<{
  locale: Locale;
  messages: Messages;
  summary: DriverSummary | null;
  tripsData: MyTripsData | null;
  assignedPanel: ReactNode;
}>) {
  const router = useRouter();
  const toast = useToast();
  const setTripActive = useFieldAccess()?.setTripActive;
  const activeTripId = tripsData?.activeTripId ?? null;

  // Keeps location tracking in step with the trip state, as on "My trips".
  useEffect(() => { if (tripsData) setTripActive?.(activeTripId !== null); }, [tripsData, activeTripId, setTripActive]);

  const copy = messages.driver.dashboard;
  const trips = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const format = formatters(locale);
  const roleName = messages.navigation.roles.driver;
  const value = (n: number | undefined) => (summary && n !== undefined ? format.number(n) : "—");

  const metrics = [
    { key: "assigned", label: copy.metrics.assigned, value: value(summary?.assigned), note: copy.metrics.assignedNote },
    { key: "ongoing", label: copy.metrics.ongoing, value: value(summary?.ongoing), note: copy.metrics.ongoingNote },
    { key: "completed", label: copy.metrics.completed, value: value(summary?.completedToday), note: copy.metrics.completedNote },
    { key: "distance", label: copy.metrics.distance, value: summary ? fill(copy.metrics.km, { km: format.number(summary.distanceTodayKm) }) : "—", note: copy.metrics.distanceNote },
  ];

  return (
    <>
      <DashboardHeader
        title={roleName}
        description={copy.description}
        messages={messages}
        showControls={false}
        action={<DriverAddTripButton locale={locale} messages={messages} data={tripsData}
          onStarted={() => { toast.show(trips.started); router.refresh(); }} />}
      />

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
        {assignedPanel}

        <article className="panel" aria-labelledby="driver-current-title">
          <header className="panel-head">
            <div className="panel-title"><h2 id="driver-current-title">{copy.currentTitle}</h2><p>{copy.currentDescription}</p></div>
            {summary?.current ? <span className={`status sm ${TRIP_TONE[summary.current.status]}`}>{fleet.statuses[summary.current.status]}</span> : null}
          </header>
          {summary === null ? (
            <p className="notice tone-warning" role="status">{messages.fleet.common.loadError}</p>
          ) : summary.current ? (
            <div className="row-list">
              <div className="row-item">
                <div className="row-text">
                  <strong>{summary.current.plate ?? trips.noVehicle} · TR-{summary.current.number}</strong>
                  <small>{format.dateTime(summary.current.startedAt)}</small>
                  <TripLines trip={summary.current} messages={messages} format={format} task={null} compact />
                </div>
                <Link className="btn compact primary" href="/trips">{trips.end}</Link>
              </div>
            </div>
          ) : (
            <p className="empty-state">{copy.noCurrent}</p>
          )}
        </article>

        <article className="panel" aria-labelledby="driver-history-title">
          <header className="panel-head">
            <div className="panel-title"><h2 id="driver-history-title">{copy.historyTitle}</h2><p>{copy.historyDescription}</p></div>
            <Link className="btn compact secondary" href="/trips">{copy.viewAll}</Link>
          </header>
          {summary === null ? (
            <p className="notice tone-warning" role="status">{messages.fleet.common.loadError}</p>
          ) : summary.history.length === 0 ? (
            <p className="empty-state">{copy.historyEmpty}</p>
          ) : (
            <div className="row-list">
              {summary.history.map((trip) => (
                <div className="row-item" key={trip.id}>
                  <div className="row-text">
                    <strong>{trip.plate ?? trips.noVehicle} · TR-{trip.number}</strong>
                    <small>{format.dateTime(trip.startedAt)}{trip.endedAt ? ` · ${fill(fleet.completedAt, { time: format.time(trip.endedAt) })}` : ""}</small>
                    <TripLines trip={trip} messages={messages} format={format} task={null} compact />
                  </div>
                  <span className={`status sm ${TRIP_TONE[trip.status]}`}>{fleet.statuses[trip.status]}</span>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>
      {toast.node}
    </>
  );
}
