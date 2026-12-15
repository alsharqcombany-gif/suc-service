"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { endOwnTrip } from "@/features/trips/actions";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";

/** Positions and statuses change during a trip; the list refreshes while visible. */
const REFRESH_MS = 30_000;

/**
 * Worker "My trips" (following the Worker prototype's trips view): one log
 * of the Worker's own trips with vehicle, time, status, and route; an active
 * trip can be ended here. Trips come from the `trips` table (`trips:own`).
 */
export function WorkerTrips({ locale, messages, data }: Readonly<{ locale: Locale; messages: Messages; data: MyTripsData }>) {
  const copy = messages.monitor.workerTrips;
  const text = messages.fleet.trips;
  const router = useRouter();
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const setTripActive = access?.setTripActive;
  const trips = data.trips.filter((trip) => trip.isMine);

  // Keeps location tracking and the live camera in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS);

  async function end() {
    if (!(await confirm({ title: copy.end, message: text.endConfirm, confirmLabel: copy.end, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await endOwnTrip();
      if (!result.ok) return setError(text.errors[result.error]);
      setError(null);
      toast.show(text.ended);
      router.refresh();
    });
  }

  return (
    <>
      <DashboardHeader title={messages.navigation.fieldPages.trips} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />

      <article className="panel">
        <header className="panel-head">
          <div className="panel-title"><h2>{copy.listTitle}</h2><p>{copy.listDescription}</p></div>
          <span className="status sm tone-neutral">{fill(copy.count, { count: format.number(trips.length) })}</span>
        </header>
        {error ? <p className="notice tone-danger fleet-panel-note" role="alert">{error}</p> : null}
        {trips.length === 0 ? (
          <p className="empty-state">{copy.empty}</p>
        ) : (
          <div className="row-list">
            {trips.map((trip) => (
              <div className="row-item" key={trip.id}>
                <div className="row-text">
                  <strong>{trip.plate ?? text.noVehicle} · TR-{trip.number}</strong>
                  <small>{format.dateTime(trip.startedAt)}</small>
                  <small>{[fill(copy.from, { place: trip.origin ?? "—" }), fill(copy.to, { place: trip.destination ?? "—" }), trip.endedAt ? fill(text.completedAt, { time: format.time(trip.endedAt) }) : null].filter(Boolean).join(" · ")}</small>
                  {trip.id === data.activeTripId
                    ? <div className="form-actions"><button type="button" className="btn primary compact" onClick={() => void end()} disabled={pending} aria-busy={pending || undefined}>{copy.end}</button></div>
                    : null}
                </div>
                <span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>
              </div>
            ))}
          </div>
        )}
      </article>
      {confirmNode}
      {toast.node}
    </>
  );
}
