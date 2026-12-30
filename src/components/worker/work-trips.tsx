"use client";

import { useEffect, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { TRIP_TONE } from "@/components/fleet/tones";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useEndTrip, useRefresh } from "@/components/offline/use-local";
import { tripNumber, type LocalTrip } from "@/features/offline/overlay";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/** Ending the Worker's own open trip from "My work"; `data` null: no trips on this page. */
export function useOwnTrip(messages: Messages, data: MyTripsData | null) {
  const copy = messages.monitor.workerTrips;
  const text = messages.fleet.trips;
  const refresh = useRefresh();
  const offline = useOffline();
  const endTrip = useEndTrip();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const setTripActive = useFieldAccess()?.setTripActive;
  const activeId = data?.activeTripId;

  // Keeps location tracking and the live camera in step with the trip state shown here.
  useEffect(() => { if (activeId !== undefined) setTripActive?.(activeId !== null); }, [activeId, setTripActive]);

  async function end() {
    const trip = data?.open.find((item) => item.id === activeId);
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

  /** The open trip's button; null for every other trip. */
  const action = (trip: LocalTrip) => trip.id !== activeId ? null : (
    <>
      <div className="form-actions"><button type="button" className="btn primary compact" onClick={() => void end()} disabled={pending} aria-busy={pending || undefined}>{copy.end}</button></div>
      {error ? <small className="notice tone-danger" role="alert">{error}</small> : null}
    </>
  );
  return { action, node: <>{confirmNode}{toast.node}</> };
}

/** One trip among the tasks: said to be a trip first, then its vehicle and number, the way and the times. */
export function WorkTripRow({ trip, locale, messages, action, focused = false }: Readonly<{ trip: LocalTrip; locale: Locale; messages: Messages; action?: React.ReactNode; /** Named by the link that opened the page (`?trip=`). */ focused?: boolean }>) {
  const tx = useContentText();
  const copy = messages.monitor.workerTrips;
  const text = messages.fleet.trips;
  const format = formatters(locale);
  return (
    <div className={`row-item${focused ? " is-focused" : ""}`} data-focus={`trip:${trip.id}`}>
      <div className="row-text">
        <strong>{[copy.trip, trip.plate].filter(Boolean).join(" · ")}{tripNumber(trip)}</strong>
        <small>{fill(copy.from, { place: tx(trip.origin) ?? "—" })} · {fill(copy.to, { place: tx(trip.destination) ?? "—" })}</small>
        <small>{[format.dateTime(trip.startedAt), trip.endedAt ? fill(text.completedAt, { time: format.time(trip.endedAt) }) : null].filter(Boolean).join(" · ")}</small>
        <OnDevice record={trip} />
        {action}
      </div>
      <span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>
    </div>
  );
}
