"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { endOwnTrip, startOwnTrip } from "@/features/trips/actions";
import { filterTrips, TRIP_STATUSES, tripStats, type MyTrip } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "./format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "./toast";
import { TRIP_TONE } from "./tones";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useViewOnly } from "@/components/layout/view-only";

type Props = Readonly<{ locale: Locale; messages: Messages; data: MyTripsData; canStart: boolean }>;

/** The list refreshes every 30 s while the page is visible (positions and speeds change). */
const REFRESH_MS = 30_000;

export function MyTripsWorkspace({ locale, messages, data, canStart }: Props) {
  // Viewing another account: no trip start or end (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const copy = messages.fleet;
  const text = copy.trips;
  const router = useRouter();
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const now = Date.parse(data.generatedAt);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [branchId, setBranchId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [cardId, setCardId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();

  const trips = useMemo(() => filterTrips(data.trips, { query, status, branchId }), [data.trips, query, status, branchId]);
  const stats = tripStats(data.trips);
  const activeTrip = data.trips.find((trip) => trip.id === data.activeTripId) ?? null;
  const setTripActive = access?.setTripActive;
  const cards = data.start.cards.filter((card) => !vehicleId || card.vehicleId === vehicleId);

  // Keeps the field camera/tracking provider in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS);

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fix = access?.fix;
    if (!fix) return setError(text.needLocation);
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    const [type, id] = String(values.destination ?? "").split(":");
    startTransition(async () => {
      const result = await startOwnTrip({
        destination: { type, id },
        origin: { lat: fix.lat, lng: fix.lng },
        vehicleId,
        cardId,
        expectedArrival: values.expectedArrival ?? "",
      });
      if (!result.ok) return setError(text.errors[result.error]);
      setError(null);
      setVehicleId("");
      setCardId("");
      toast.show(text.started);
      router.refresh();
    });
  }

  async function end() {
    if (!(await confirm({ title: text.end, message: text.endConfirm, confirmLabel: text.end, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await endOwnTrip();
      if (!result.ok) return setError(text.errors[result.error]);
      setError(null);
      toast.show(text.ended);
      router.refresh();
    });
  }

  function arrival(trip: MyTrip): { label: string; value: string } {
    if (trip.status === "completed") return { label: text.arrival, value: fill(text.completedAt, { time: format.time(trip.endedAt) }) };
    if (trip.status === "late" && trip.expectedArrivalAt) {
      return { label: text.arrivalLate, value: fill(text.lateBy, { minutes: format.number(Math.max(1, Math.round((now - Date.parse(trip.expectedArrivalAt)) / 60_000))) }) };
    }
    const eta = trip.estimatedArrivalAt ?? trip.expectedArrivalAt;
    return { label: text.arrival, value: eta ? format.time(eta) : "—" };
  }

  const summary = [
    { label: text.stats.active, value: stats.active, icon: "M3 12h18M12 3v18", tone: "tone-info" },
    { label: text.stats.late, value: stats.late, icon: "M12 8v5m0 4h.01M5 20h14L12 4z", tone: "tone-danger" },
    { label: text.stats.onRoad, value: stats.onRoad, icon: "M3 10h18v9H3zM5 10l2-6h10l2 6", tone: "tone-brand" },
    { label: text.stats.completed, value: stats.completed, icon: "M5 12l4 4L19 6", tone: "tone-success" },
  ];

  const startForm = (
    <form className="fleet-filters" onSubmit={start} aria-busy={pending || undefined}>
      <label className="field compact">
        {text.destination}
        <select className="select" name="destination" required defaultValue="">
          <option value="" disabled>{text.chooseDestination}</option>
          <optgroup label={text.branchGroup}>
            {data.start.destinations.filter((zone) => zone.type === "branch").map((zone) => <option key={zone.id} value={`branch:${zone.id}`}>{zone.name}</option>)}
          </optgroup>
          <optgroup label={text.centerGroup}>
            {data.start.destinations.filter((zone) => zone.type === "center").map((zone) => <option key={zone.id} value={`center:${zone.id}`}>{zone.name}</option>)}
          </optgroup>
        </select>
      </label>
      <label className="field compact">
        {text.vehicle}
        <select className="select" value={vehicleId} onChange={(event) => { setVehicleId(event.currentTarget.value); setCardId(""); }}>
          <option value="">{text.noVehicle}</option>
          {data.start.vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}{vehicle.description ? ` · ${vehicle.description}` : ""}</option>)}
        </select>
      </label>
      <label className="field compact">
        {text.card}
        <select className="select" value={cardId} onChange={(event) => {
          const value = event.currentTarget.value;
          setCardId(value);
          const card = data.start.cards.find((option) => option.id === value);
          if (card) setVehicleId(card.vehicleId);
        }}>
          <option value="">{text.noCard}</option>
          {cards.map((card) => {
            const plate = data.start.vehicles.find((vehicle) => vehicle.id === card.vehicleId)?.plate;
            return <option key={card.id} value={card.id}>MC-{card.number}{plate ? ` · ${plate}` : ""}</option>;
          })}
        </select>
      </label>
      <label className="field compact">
        {text.expectedArrival}
        <input className="input" name="expectedArrival" type="datetime-local" aria-describedby="fleet-arrival-hint" />
      </label>
      <div className="fleet-filter-action">
        <button type="submit" className="btn primary" disabled={pending || !access?.fix} aria-busy={pending || undefined}>{pending ? copy.common.saving : text.start}</button>
      </div>
      <p className="hint fleet-form-hint" id="fleet-arrival-hint">
        {text.expectedArrivalHint} {text.cardAdvanceNote} {!access?.fix ? text.locating : ""}
      </p>
    </form>
  );

  return (
    <>
      <DashboardHeader
        title={text.title}
        description={text.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<span className="live-indicator">{text.live} · {fill(text.refreshed, { time: format.time(data.generatedAt) })}</span>}
      />
      <section className="stat-grid fleet-stat-grid" aria-label={text.title}>
        {summary.map((item) => (
          <article className={`stat-card with-icon ${item.tone}`} key={item.label}>
            <span className="icon-tile" aria-hidden="true"><svg viewBox="0 0 24 24"><path d={item.icon} /></svg></span>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{format.number(item.value)}</strong>
          </article>
        ))}
      </section>

      {canStart && !viewOnly ? (
        <article className="panel span-all">
          <header className="panel-head compact">
            <div className="panel-title"><h2>{text.startTitle}</h2><p>{text.startDescription}</p></div>
            {activeTrip ? <button type="button" className="btn danger" onClick={() => void end()} disabled={pending}>{text.end}</button> : null}
          </header>
          {activeTrip ? (
            <p className="notice tone-info fleet-panel-note">{text.activeNote} · TR-{activeTrip.number} → {activeTrip.destination ?? "—"}</p>
          ) : data.start.destinations.length === 0 ? (
            <p className="notice fleet-panel-note">{text.noDestinations}</p>
          ) : startForm}
          {error ? <p className="notice tone-danger fleet-panel-note" role="alert">{error}</p> : null}
        </article>
      ) : null}

      <article className="panel span-all">
        <div className="fleet-filters">
          <label className="field compact">
            {text.searchLabel}
            <input className="input" type="search" value={query} placeholder={text.searchPlaceholder} onChange={(event) => setQuery(event.currentTarget.value)} />
          </label>
          <label className="field compact">
            {text.statusFilter}
            <select className="select" value={status} onChange={(event) => setStatus(event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {TRIP_STATUSES.map((value) => <option key={value} value={value}>{text.statuses[value]}</option>)}
            </select>
          </label>
          <label className="field compact">
            {text.branchFilter}
            <select className="select" value={branchId} onChange={(event) => setBranchId(event.currentTarget.value)}>
              <option value="">{copy.common.all}</option>
              {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select>
          </label>
          <span className="fleet-result-count" aria-live="polite">{fill(text.shown, { count: format.number(trips.length) })}</span>
        </div>
        {data.trips.length === 0 ? (
          <div className="empty-state centered"><strong>{text.emptyTitle}</strong><p>{text.emptyDescription}</p></div>
        ) : trips.length === 0 ? (
          <div className="empty-state centered"><strong>{text.noMatches}</strong></div>
        ) : (
          <div className="fleet-trip-list">
            {trips.map((trip) => {
              const eta = arrival(trip);
              return (
                <article className="fleet-trip-card" key={trip.id}>
                  <div className="fleet-trip-vehicle">
                    <span className="icon-tile tone-brand" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 10h18v9H3zM5 10l2-6h10l2 6M6 19v2m12-2v2" /></svg></span>
                    <div>
                      <strong>{trip.plate ?? text.noVehicle} · {trip.traveler}</strong>
                      <small>
                        {[trip.vehicleDescription, `TR-${trip.number}`, trip.isMine ? text.mine : null].filter(Boolean).join(" · ")}
                      </small>
                      <span className="fleet-badges">
                        <span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>
                        {trip.cardId && trip.cardNumber !== null ? (
                          <Link className="status sm no-dot tone-neutral" href={`/maintenance-cards/${trip.cardId}`}>{fill(text.linkedCard, { code: `MC-${trip.cardNumber}` })}</Link>
                        ) : null}
                      </span>
                    </div>
                  </div>
                  <div className="fleet-trip-route">
                    <span>{trip.origin ?? text.startPoint}</span>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
                    <span>{trip.destination ?? "—"}</span>
                  </div>
                  <dl className="fleet-trip-details">
                    <div><dt>{text.remaining}</dt><dd>{trip.remainingM !== null ? fill(text.kmValue, { value: format.number(Math.round(trip.remainingM / 100) / 10) }) : "—"}</dd></div>
                    <div><dt>{text.speed}</dt><dd>{trip.speedMps !== null ? fill(text.speedValue, { value: format.number(Math.round(trip.speedMps * 3.6)) }) : "—"}</dd></div>
                    <div><dt>{eta.label}</dt><dd>{eta.value}</dd></div>
                  </dl>
                </article>
              );
            })}
          </div>
        )}
      </article>
      {confirmNode}
      {toast.node}
    </>
  );
}
