"use client";

import { useEffect, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { LoadMoreButton } from "@/components/layout/load-more";
import { SearchedTripsNotice, useSearchedTrips, useTripList } from "@/components/fleet/trip-list";
import { TRIP_PAGE_SIZE } from "@/features/trips/model";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useEndTrip, useLocalTrips, useRefresh } from "@/components/offline/use-local";
import { tripNumber } from "@/features/offline/overlay";

/** Positions and statuses change during a trip; the list refreshes while visible. */
const REFRESH_MS = 30_000;

/**
 * Worker "My trips" (following the Worker prototype's trips view): one log
 * of the Worker's own trips with vehicle, time, status, and route; an active
 * trip can be ended here. Trips come from the `trips` table (`trips:own`).
 */
export function WorkerTrips({ locale, messages, data: serverData }: Readonly<{ locale: Locale; messages: Messages; data: MyTripsData }>) {
  const tx = useContentText();
  const copy = messages.monitor.workerTrips;
  const text = messages.fleet.trips;
  const refresh = useRefresh();
  const offline = useOffline();
  const endTrip = useEndTrip();
  const data = useLocalTrips(serverData);
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const setTripActive = access?.setTripActive;
  // Own trips only (scope "own"), read page by page; the count is every trip, not the pages read.
  const searched = useSearchedTrips();
  const list = useTripList(data, TRIP_PAGE_SIZE, searched.filters);
  const trips = list.items;
  const total = data.ended + data.open.length;

  // Keeps location tracking and the live camera in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS, { live: data.activeTripId === null });

  async function end() {
    const trip = data.open.find((item) => item.id === data.activeTripId);
    if (!trip) return;
    if (!(await confirm({ title: copy.end, message: text.endConfirm, confirmLabel: copy.end, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await endTrip(trip).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined }));
      if (!result.ok) return setError(result.message ?? text.errors[result.error]);
      setError(null);
      toast.show(result.saved && offline ? offline.copy.saved.toast : text.ended);
      refresh(true);
    });
  }

  return (
    <>
      <DashboardHeader title={messages.navigation.fieldPages.trips} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />

      <Card as="article" kind="page" title={copy.listTitle} description={copy.listDescription} actions={<span className="status sm tone-neutral">{fill(copy.count, { count: format.number(total) })}</span>}>{error ? <p className="notice tone-danger fleet-panel-note" role="alert">{error}</p> : null}<SearchedTripsNotice query={searched.query} messages={messages} />{trips.length === 0 ? (
          <p className="empty-state">{list.loading ? messages.loadMore.loading : searched.query ? messages.search.trips.none : copy.empty}</p>
        ) : (
          <>
            <div className="row-list row-grid" id="worker-trips-list">
              {trips.map((trip) => (
                <div className="row-item" key={trip.id}>
                  <div className="row-text">
                    <strong>{trip.plate ?? text.noVehicle}{tripNumber(trip)}</strong>
                    <small>{format.dateTime(trip.startedAt)}</small>
                    <small>{[fill(copy.from, { place: tx(trip.origin) ?? "—" }), fill(copy.to, { place: tx(trip.destination) ?? "—" }), trip.endedAt ? fill(text.completedAt, { time: format.time(trip.endedAt) }) : null].filter(Boolean).join(" · ")}</small>
                    <OnDevice record={trip} />
                    {trip.id === data.activeTripId
                      ? <div className="form-actions"><button type="button" className="btn primary compact" onClick={() => void end()} disabled={pending} aria-busy={pending || undefined}>{copy.end}</button></div>
                      : null}
                  </div>
                  <span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>
                </div>
              ))}
            </div>
            {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls="worker-trips-list" shown={format.number(trips.length)} total={searched.query ? undefined : format.number(total)} /> : null}
          </>
        )}</Card>
      {confirmNode}
      {toast.node}
    </>
  );
}
