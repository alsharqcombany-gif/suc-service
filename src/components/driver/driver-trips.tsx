"use client";

import Link from "next/link";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, StopIcon } from "@/components/fleet/modal-icons";
import { TRIP_TONE } from "@/components/fleet/tones";
import { VoiceNote } from "@/components/media/voice-note";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { DriverAddTripButton } from "./driver-start-trip";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { tripDistanceKm, type MyTrip } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useViewOnly } from "@/components/layout/view-only";
import { LoadMoreButton } from "@/components/layout/load-more";
import { SearchedTripsNotice, useSearchedTrips, useTripList } from "@/components/fleet/trip-list";
import { TRIP_PAGE_SIZE } from "@/features/trips/model";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useEndTrip, useLocalTrips, useRefresh } from "@/components/offline/use-local";
import { tripNumber } from "@/features/offline/overlay";

/** Positions and statuses change during a trip; the page refreshes while visible. */
const REFRESH_MS = 30_000;

/**
 * Driver "My trips" (2026-12-10, following the Driver prototype): the trip
 * log, with "Add trip" in the header (opens the start-trip dialog; also opened
 * by ?task= from "Start trip" on the dashboard); the ongoing trip is ended
 * with the arrival odometer. The server enforces every rule again.
 */
export function DriverTrips({ locale, messages, data: serverData, initialTaskId }: Readonly<{ locale: Locale; messages: Messages; data: MyTripsData; initialTaskId: string | null }>) {
  const tx = useContentText();
  const copy = messages.driver.trips;
  const fleet = messages.fleet.trips;
  const router = useRouter();
  const refresh = useRefresh();
  const offline = useOffline();
  const data = useLocalTrips(serverData);
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const [ending, setEnding] = useState(false);
  // Viewing another account: no "end trip" (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  // Set after ending a trip that serves an assigned task: the task stays open and must be completed separately.
  const [endedTask, setEndedTask] = useState<string | null>(null);
  // Own trips only (scope "driver"), read page by page; the count is every trip, not the pages read.
  const searched = useSearchedTrips();
  const list = useTripList(data, TRIP_PAGE_SIZE, searched.filters);
  const trips = list.items;
  const total = data.ended + data.open.length;
  const active = data.open.find((trip) => trip.id === data.activeTripId) ?? null;
  const setTripActive = access?.setTripActive;

  // Keeps location tracking and the live camera in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS, { live: data.activeTripId === null });

  const activeTask = active?.assignedTaskId ? tx(data.start.assignments.find((task) => task.taskId === active.assignedTaskId)?.description) ?? null : null;

  return (
    <>
      <DashboardHeader title={messages.driver.tripsPage} description={copy.description} messages={messages} showControls={false} showHeaderImage={false}
        action={<DriverAddTripButton locale={locale} messages={messages} data={data} initialTaskId={initialTaskId}
          onStarted={(saved) => {
            setEndedTask(null);
            toast.show(saved && offline ? offline.copy.saved.toast : copy.started);
            // Drop ?task= so a refresh does not reopen a task already started.
            if (saved) window.history.replaceState(null, "", "/trips");
            else router.replace("/trips");
            refresh(true);
          }} />} />

      {active ? (
        <Card as="article" className="current-trip-card" titleId="driver-active-title" title={copy.activeTitle} description={format.dateTime(active.startedAt)} actions={<span className={`status sm ${TRIP_TONE[active.status]}`}>{fleet.statuses[active.status]}</span>} aria-labelledby="driver-active-title"><TripLines trip={active} messages={messages} format={format} task={activeTask} />{activeTask ? <p className="notice fleet-panel-note" role="note">{fill(copy.taskNotCompletedNote, { task: activeTask })}</p> : null}<div className="form-actions fleet-panel-note">
            {viewOnly ? null : <button type="button" className="btn primary" onClick={() => setEnding(true)}>{copy.end}</button>}
          </div></Card>
      ) : endedTask ? (
        <p className="notice tone-info" role="status">
          {copy.endedTaskOpen} <Link href="/">{copy.goToTasks}</Link>
        </p>
      ) : null}

      <Card as="article" kind="page" titleId="driver-log-title" title={copy.listTitle} description={copy.listDescription} actions={<span className="status sm tone-neutral">{fill(copy.count, { count: format.number(total) })}</span>} aria-labelledby="driver-log-title"><SearchedTripsNotice query={searched.query} messages={messages} />{trips.length === 0 ? (
          <p className="empty-state">{list.loading ? messages.loadMore.loading : searched.query ? messages.search.trips.none : copy.empty}</p>
        ) : (
          <>
            <div className="row-list row-grid" id="driver-log-list">
              {trips.map((trip) => (
                <div className="row-item" key={trip.id}>
                  <div className="row-text">
                    <strong>{trip.plate ?? copy.noVehicle}{tripNumber(trip)}</strong>
                    <small>{format.dateTime(trip.startedAt)}{trip.endedAt ? ` · ${fill(fleet.completedAt, { time: format.time(trip.endedAt) })}` : ""}</small>
                    <TripLines trip={trip} messages={messages} format={format} task={null} compact />
                    <OnDevice record={trip} />
                  </div>
                  <span className={`status sm ${TRIP_TONE[trip.status]}`}>{fleet.statuses[trip.status]}</span>
                </div>
              ))}
            </div>
            {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls="driver-log-list" shown={format.number(trips.length)} total={searched.query ? undefined : format.number(total)} /> : null}
          </>
        )}</Card>

      {active ? (
        <EndDriverTripDialog open={ending} trip={active} task={activeTask} locale={locale} messages={messages} onClose={() => setEnding(false)}
          onEnded={(saved) => { setEnding(false); setEndedTask(activeTask); toast.show(saved && offline ? offline.copy.saved.toast : activeTask ? copy.endedTaskOpen : copy.ended); refresh(true); }} />
      ) : null}
      {toast.node}
    </>
  );
}

/** Ends the Driver's ongoing trip with the arrival odometer (also used on the active-task card). The server enforces every rule again. */
export function EndDriverTripDialog({ open, trip, task, locale, messages, onClose, onEnded }: Readonly<{
  open: boolean;
  trip: MyTrip;
  /** The assigned task the trip serves: it stays open and is completed separately. */
  task: string | null;
  locale: Locale;
  messages: Messages;
  onClose: () => void;
  onEnded: (/** On this device only, for now. */ saved: boolean) => void;
}>) {
  const copy = messages.driver.trips;
  const endTrip = useEndTrip();
  const format = formatters(locale);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    if (pending) return;
    setError(null);
    onClose();
  }

  function end(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const odometer = String(new FormData(event.currentTarget).get("odometer") ?? "");
    startTransition(async () => {
      const result = await endTrip(trip, odometer).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined }));
      if (!result.ok) return setError(result.message ?? messages.fleet.trips.errors[result.error]);
      setError(null);
      onEnded(result.saved);
    });
  }

  return (
    <FleetModal open={open} onClose={close} titleId="driver-end-title" title={copy.endTitle}
      description={fill(copy.endDescription, { km: format.number(trip.startOdometerKm ?? 0) })} busy={pending} icon={<StopIcon />}>
      {open ? (
        <form className="fleet-form" onSubmit={end} aria-busy={pending || undefined}>
          <fieldset className="fleet-fieldset" disabled={pending}>
            <label className="field">
              <span className="field-label">{copy.odometerEnd} <span className="required">*</span></span>
              <input className="input" name="odometer" inputMode="numeric" maxLength={7} required autoComplete="off"
                defaultValue={trip.startOdometerKm !== null ? String(trip.startOdometerKm) : ""} />
            </label>
            {task ? <p className="notice" role="note">{fill(copy.taskNotCompletedNote, { task })}</p> : null}
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" aria-busy={pending || undefined}><StopIcon />{pending ? copy.ending : copy.end}</button>
              <button className="btn secondary" type="button" onClick={close} disabled={pending}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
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
  const tx = useContentText();
  const copy = messages.driver.trips;
  const distance = tripDistanceKm(trip);
  const odometer = trip.startOdometerKm === null ? null
    : trip.endOdometerKm === null ? fill(copy.odometerOpen, { start: format.number(trip.startOdometerKm) })
      : fill(copy.odometer, { start: format.number(trip.startOdometerKm), end: format.number(trip.endOdometerKm) });
  // A recorded reason (2026-12-30) has no text: the kind of reason is named and the recording is under the lines.
  const reason = trip.purpose === "other" ? tx(trip.purposeNote) ?? copy.purposes.other : trip.purpose ? copy.purposes[trip.purpose] : null;
  const lines = [
    fill(copy.route, { from: tx(trip.origin) ?? copy.startPoint, to: tx(trip.destination) ?? "—" }),
    reason ? fill(copy.purposeLine, { reason }) : null,
    [odometer, distance !== null ? fill(copy.distance, { km: format.number(distance) }) : null].filter(Boolean).join(" · ") || null,
    trip.cardNumber !== null ? fill(copy.card, { number: String(trip.cardNumber) }) : null,
    task ? fill(copy.task, { description: task }) : null,
  ].filter((line): line is string => Boolean(line));
  const voice = <VoiceNote url={trip.purposeVoiceUrl ?? null} gone={trip.purposeVoiceGone} label={copy.purpose} messages={messages} />;
  if (compact) return <>{lines.map((line) => <small key={line}>{line}</small>)}{voice}</>;
  return (
    <div className="row-text fleet-panel-note">
      {lines.map((line, index) => index === 0 ? <strong key={line}>{line}</strong> : <small key={line}>{line}</small>)}
      {voice}
    </div>
  );
}
