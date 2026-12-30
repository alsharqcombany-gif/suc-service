"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import type { AssignmentStatus } from "@/features/assignments/model";
import type { DriverSummary } from "@/features/driver/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { showTaskDone, TaskDonePopup } from "@/components/dashboard/task-done";
import { DriverAddTripButton } from "./driver-start-trip";
import { TripLines } from "./driver-trips";
import { LoadMoreButton } from "@/components/layout/load-more";
import { useTripList } from "@/components/fleet/trip-list";
import { DASHBOARD_TRIPS } from "@/features/driver/model";
import type { MyTrip, TripFilters } from "@/features/trips/model";
import { Card } from "@/components/layout/card";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useLocalTrips, useRefresh } from "@/components/offline/use-local";
import { tripNumber } from "@/features/offline/overlay";

/** The card lists the ongoing trip, then the ended ones (read page by page). */
const ENDED: TripFilters = { query: "", status: "completed", branchId: "" };

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

/**
 * Driver dashboard (2026-12-10): live trip summary from the Driver's own trips
 * and assigned tasks, the tasks assigned to them (with "Start trip" for tasks
 * that carry a vehicle) and "My tasks and trips": the Driver's own trip log,
 * ongoing trip first, the same list as the page of that name (it showed only
 * the ongoing trip before 2026-12-16, so it looked empty between trips).
 * "Add trip" opens the start-trip form in a dialog here. `summary` and
 * `tripsData` are null when loading failed (values show as dashes).
 */
export function DriverDashboard({ locale, messages, summary, tripsData: serverTrips, assignedPanel, assignmentCounts }: Readonly<{
  locale: Locale;
  messages: Messages;
  summary: DriverSummary | null;
  tripsData: MyTripsData | null;
  assignedPanel: ReactNode;
  assignmentCounts: Record<AssignmentStatus, number> | null;
}>) {
  const refresh = useRefresh();
  const offline = useOffline();
  const tripsData = useLocalTrips(serverTrips);
  const toast = useToast();
  const setTripActive = useFieldAccess()?.setTripActive;
  const activeTripId = tripsData?.activeTripId ?? null;
  // The ongoing trip on top, then ended trips newest first (the first page leaves room for the ongoing one).
  const tripList = useTripList(tripsData, DASHBOARD_TRIPS, ENDED, ENDED);
  const active = tripsData?.open.find((trip) => trip.id === activeTripId);
  const myTrips: MyTrip[] = active ? [active, ...tripList.items.filter((trip) => trip.id !== active.id)] : [...tripList.items];
  const tripTotal = tripsData ? tripsData.ended + (active ? 1 : 0) : 0;

  // Keeps location tracking in step with the trip state, as on "My trips".
  useEffect(() => { if (tripsData) setTripActive?.(activeTripId !== null); }, [tripsData, activeTripId, setTripActive]);

  const copy = messages.driver.dashboard;
  const trips = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const format = formatters(locale);
  const roleName = messages.navigation.roles.driver;
  const value = (n: number | undefined) => (summary && n !== undefined ? format.number(n) : "—");
  const assignmentValue = (status: AssignmentStatus) => assignmentCounts ? format.number(assignmentCounts[status]) : "—";

  const metrics = [
    { key: "assigned", label: copy.metrics.assigned, value: value(summary?.assigned), note: copy.metrics.assignedNote },
    { key: "new-tasks", label: copy.metrics.newTasks, value: assignmentValue("new"), note: copy.metrics.newTasksNote },
    { key: "in-progress-tasks", label: copy.metrics.inProgressTasks, value: assignmentValue("in_progress"), note: copy.metrics.inProgressTasksNote },
    { key: "ongoing", label: copy.metrics.ongoing, value: value(summary?.ongoing), note: copy.metrics.ongoingNote },
    { key: "completed", label: copy.metrics.completed, value: value(summary?.completedToday), note: copy.metrics.completedNote },
    { key: "distance", label: copy.metrics.distance, value: summary ? fill(copy.metrics.km, { km: format.number(summary.distanceTodayKm) }) : "—", note: copy.metrics.distanceNote },
  ];
  const addTripButton = <DriverAddTripButton locale={locale} messages={messages} data={tripsData}
    onStarted={(saved) => { showTaskDone(false); toast.show(saved && offline ? offline.copy.saved.toast : trips.started); refresh(true); }} />;

  return (
    <>
      <DashboardHeader
        title={roleName}
        description={copy.description}
        messages={messages}
        showControls={false}
        // Every role dashboard uses the full shared header (image height), like Follow-up.
        compact={false}
        action={addTripButton}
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

      {/* First card: "My tasks and trips" (the ongoing trip); second: tasks assigned to me (user request 2026-12-12). */}
      <section className="content-grid" aria-label={roleName}>
        <Card as="article" titleId="driver-current-title" title={messages.driver.tripsPage} description={copy.currentDescription} actions={summary?.current ? <span className={`status sm ${TRIP_TONE[summary.current.status]}`}>{fleet.statuses[summary.current.status]}</span> : null} aria-labelledby="driver-current-title">{summary === null || tripsData === null ? (
            <p className="notice tone-warning" role="status">{messages.fleet.common.loadError}</p>
          ) : myTrips.length === 0 ? (
            <p className="empty-state">{copy.noTrips}</p>
          ) : (
            <>
              <div className="row-list" id="driver-trips-list">
                {myTrips.map((trip) => (
                  <div className="row-item" key={trip.id}>
                    <div className="row-text">
                      <strong>{trip.plate ?? trips.noVehicle}{tripNumber(trip)}</strong>
                      <small>{format.dateTime(trip.startedAt)}{trip.endedAt ? ` · ${fill(fleet.completedAt, { time: format.time(trip.endedAt) })}` : ""}</small>
                      <TripLines trip={trip} messages={messages} format={format} task={null} compact />
                    <OnDevice record={trip} />
                    </div>
                    {trip.id === activeTripId
                      ? <Link className="btn compact primary" href="/trips">{trips.end}</Link>
                      : <span className={`status sm ${TRIP_TONE[trip.status]}`}>{fleet.statuses[trip.status]}</span>}
                  </div>
                ))}
              </div>
              {tripList.hasMore ? <LoadMoreButton messages={messages} onClick={tripList.more} fit={tripList.fit} pending={tripList.pending} failed={tripList.failed} shown={format.number(myTrips.length)} total={format.number(tripTotal)} controls="driver-trips-list" /> : null}
            </>
          )}</Card>

        {assignedPanel}
      </section>
      <TaskDonePopup messages={messages} action={addTripButton} />
      {toast.node}
    </>
  );
}
