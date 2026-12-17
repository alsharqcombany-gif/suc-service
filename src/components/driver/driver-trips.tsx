"use client";

import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, StopIcon } from "@/components/fleet/modal-icons";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { DriverAddTripButton } from "./driver-start-trip";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { endOwnTrip } from "@/features/trips/actions";
import { tripDistanceKm, type MyTrip } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useViewOnly } from "@/components/layout/view-only";
import { LoadMoreButton } from "@/components/layout/load-more";
import { useTripList } from "@/components/fleet/trip-list";
import { TRIP_PAGE_SIZE } from "@/features/trips/model";

/** Positions and statuses change during a trip; the page refreshes while visible. */
const REFRESH_MS = 30_000;

/**
 * Driver "My trips" (2026-12-10, following the Driver prototype): the trip
 * log, with "Add trip" in the header (opens the start-trip dialog; also opened
 * by ?task= from "Start trip" on the dashboard); the ongoing trip is ended
 * with the arrival odometer. The server enforces every rule again.
 */
export function DriverTrips({ locale, messages, data, initialTaskId }: Readonly<{ locale: Locale; messages: Messages; data: MyTripsData; initialTaskId: string | null }>) {
  const copy = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const router = useRouter();
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  // Viewing another account: no "end trip" (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  // Set after ending a trip that serves an assigned task: the task stays open and must be completed separately.
  const [endedTask, setEndedTask] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Own trips only (scope "driver"), read page by page; the count is every trip, not the pages read.
  const list = useTripList(data, TRIP_PAGE_SIZE);
  const trips = list.items;
  const total = data.ended + data.open.length;
  const active = data.open.find((trip) => trip.id === data.activeTripId) ?? null;
  const setTripActive = access?.setTripActive;

  // Keeps location tracking and the live camera in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS);

  function end(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const odometer = new FormData(event.currentTarget).get("odometer") ?? "";
    startTransition(async () => {
      const result = await endOwnTrip({ odometer }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setEndError(fleet.errors[result.error]);
      setEndError(null);
      setEnding(false);
      setEndedTask(activeTask);
      toast.show(activeTask ? copy.endedTaskOpen : copy.ended);
      router.refresh();
    });
  }

  const activeTask = active?.assignedTaskId ? data.start.assignments.find((task) => task.taskId === active.assignedTaskId)?.description ?? null : null;

  return (
    <>
      <DashboardHeader title={messages.driver.tripsPage} description={copy.description} messages={messages} showControls={false} showHeaderImage={false}
        action={<DriverAddTripButton locale={locale} messages={messages} data={data} initialTaskId={initialTaskId}
          onStarted={() => {
            setEndedTask(null);
            toast.show(copy.started);
            // Drop ?task= so a refresh does not reopen a task already started.
            router.replace("/trips");
            router.refresh();
          }} />} />

      {active ? (
        <article className="panel" aria-labelledby="driver-active-title">
          <header className="panel-head">
            <div className="panel-title"><h2 id="driver-active-title">{copy.activeTitle}</h2><p>{format.dateTime(active.startedAt)}</p></div>
            <span className={`status sm ${TRIP_TONE[active.status]}`}>{fleet.statuses[active.status]}</span>
          </header>
          <TripLines trip={active} messages={messages} format={format} task={activeTask} />
          {activeTask ? <p className="notice fleet-panel-note" role="note">{fill(copy.taskNotCompletedNote, { task: activeTask })}</p> : null}
          <div className="form-actions fleet-panel-note">
            {viewOnly ? null : <button type="button" className="btn primary" onClick={() => { setEndError(null); setEnding(true); }} disabled={pending}>{copy.end}</button>}
          </div>
        </article>
      ) : endedTask ? (
        <p className="notice tone-info" role="status">
          {copy.endedTaskOpen} <Link href="/">{copy.goToTasks}</Link>
        </p>
      ) : null}

      <article className="panel" aria-labelledby="driver-log-title">
        <header className="panel-head">
          <div className="panel-title"><h2 id="driver-log-title">{copy.listTitle}</h2><p>{copy.listDescription}</p></div>
          <span className="status sm tone-neutral">{fill(copy.count, { count: format.number(total) })}</span>
        </header>
        {trips.length === 0 ? (
          <p className="empty-state">{copy.empty}</p>
        ) : (
          <>
            <div className="row-list" id="driver-log-list">
              {trips.map((trip) => (
                <div className="row-item" key={trip.id}>
                  <div className="row-text">
                    <strong>{trip.plate ?? copy.noVehicle} · TR-{trip.number}</strong>
                    <small>{format.dateTime(trip.startedAt)}{trip.endedAt ? ` · ${fill(fleet.completedAt, { time: format.time(trip.endedAt) })}` : ""}</small>
                    <TripLines trip={trip} messages={messages} format={format} task={null} compact />
                  </div>
                  <span className={`status sm ${TRIP_TONE[trip.status]}`}>{fleet.statuses[trip.status]}</span>
                </div>
              ))}
            </div>
            {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls="driver-log-list" shown={format.number(trips.length)} total={format.number(total)} /> : null}
          </>
        )}
      </article>

      {active ? (
        <FleetModal open={ending} onClose={() => { if (!pending) setEnding(false); }} titleId="driver-end-title" title={copy.endTitle}
          description={fill(copy.endDescription, { km: format.number(active.startOdometerKm ?? 0) })} busy={pending} icon={<StopIcon />}>
          {ending ? (
            <form className="fleet-form" onSubmit={end} aria-busy={pending || undefined}>
              <fieldset className="fleet-fieldset" disabled={pending}>
                <label className="field">
                  <span className="field-label">{copy.odometerEnd} <span className="required">*</span></span>
                  <input className="input" name="odometer" inputMode="numeric" maxLength={7} required autoComplete="off"
                    defaultValue={active.startOdometerKm !== null ? String(active.startOdometerKm) : ""} />
                </label>
                {activeTask ? <p className="notice" role="note">{fill(copy.taskNotCompletedNote, { task: activeTask })}</p> : null}
                {endError ? <p className="notice tone-danger" role="alert">{endError}</p> : null}
                <ModalActions>
                  <button className="btn primary" type="submit" aria-busy={pending || undefined}><StopIcon />{pending ? copy.ending : copy.end}</button>
                  <button className="btn secondary" type="button" onClick={() => setEnding(false)} disabled={pending}><CancelIcon />{copy.cancel}</button>
                </ModalActions>
              </fieldset>
            </form>
          ) : null}
        </FleetModal>
      ) : null}
      {toast.node}
    </>
  );
}

/** Route, odometer, distance, card and task lines of one trip. */
export function TripLines({ trip, messages, format, task, compact }: Readonly<{
  trip: MyTrip;
  messages: Messages;
  format: ReturnType<typeof formatters>;
  task: string | null;
  compact?: boolean;
}>) {
  const copy = messages.driver.trips;
  const distance = tripDistanceKm(trip);
  const odometer = trip.startOdometerKm === null ? null
    : trip.endOdometerKm === null ? fill(copy.odometerOpen, { start: format.number(trip.startOdometerKm) })
      : fill(copy.odometer, { start: format.number(trip.startOdometerKm), end: format.number(trip.endOdometerKm) });
  const reason = trip.purpose === "other" ? trip.purposeNote : trip.purpose ? copy.purposes[trip.purpose] : null;
  const lines = [
    fill(copy.route, { from: trip.origin ?? copy.startPoint, to: trip.destination ?? "—" }),
    reason ? fill(copy.purposeLine, { reason }) : null,
    [odometer, distance !== null ? fill(copy.distance, { km: format.number(distance) }) : null].filter(Boolean).join(" · ") || null,
    trip.cardNumber !== null ? fill(copy.card, { number: String(trip.cardNumber) }) : null,
    task ? fill(copy.task, { description: task }) : null,
  ].filter((line): line is string => Boolean(line));
  if (compact) return <>{lines.map((line) => <small key={line}>{line}</small>)}</>;
  return (
    <div className="row-text fleet-panel-note">
      {lines.map((line, index) => index === 0 ? <strong key={line}>{line}</strong> : <small key={line}>{line}</small>)}
    </div>
  );
}
