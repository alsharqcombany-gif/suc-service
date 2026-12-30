"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useTransition, type FormEvent } from "react";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useEndTrip, useLocalTrips, useRefresh, useStartTrip } from "@/components/offline/use-local";
import { tripNumber } from "@/features/offline/overlay";
import { TRIP_PAGE_SIZE, TRIP_STATUSES, tripStatsOf, type MyTrip } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { Tile } from "@/components/worker/start-task-steps";
import { CarPicture } from "@/components/worker/task-icons";
import { fill, formatters } from "./format";
import { TileField } from "./tile-field";
import { NonePicture } from "./tile-icons";
import { BranchPicture, WorkshopPicture } from "./trip-pictures";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "./toast";
import { TRIP_TONE } from "./tones";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useViewOnly } from "@/components/layout/view-only";
import { LoadMoreButton } from "@/components/layout/load-more";
import { useSearchedTrips, useTripList } from "./trip-list";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{ locale: Locale; messages: Messages; data: MyTripsData; canStart: boolean }>;

/** The list refreshes every 30 s while the page is visible (positions and speeds change). */
const REFRESH_MS = 30_000;
/** The search is sent to the server once typing pauses (the list is read page by page). */
const SEARCH_DELAY_MS = 300;

export function MyTripsWorkspace({ locale, messages, data: serverData, canStart }: Props) {
  const tx = useContentText();
  // Viewing another account: no trip start or end (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const copy = messages.fleet;
  const text = copy.trips;
  const refresh = useRefresh();
  const offline = useOffline();
  const startTrip = useStartTrip();
  const endTrip = useEndTrip();
  const data = useLocalTrips(serverData);
  const toast = useToast();
  const access = useFieldAccess();
  const format = formatters(locale);
  const now = Date.parse(data.generatedAt);
  // A search result (`?q=TR-12`) fills the page's own search, also when the page is already open.
  const { query: asked } = useSearchedTrips();
  const [seen, setSeen] = useState(asked);
  const [query, setQuery] = useState(asked);
  const [searched, setSearched] = useState(asked);
  if (seen !== asked) {
    setSeen(asked);
    setQuery(asked);
    setSearched(asked);
  }
  const [status, setStatus] = useState("");
  const [branchId, setBranchId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [cardId, setCardId] = useState("");
  /** `branch:<id>` or `center:<id>`. */
  const [destination, setDestination] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();

  useEffect(() => {
    const timer = window.setTimeout(() => setSearched(query), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);
  const filters = useMemo(() => ({ query: searched, status, branchId }), [searched, status, branchId]);
  const list = useTripList(data, TRIP_PAGE_SIZE, filters);
  const trips = list.items;
  // Counts over every trip in scope (open trips and the number of ended ones), not only the pages read.
  const stats = (data === serverData ? data.stats : null) ?? tripStatsOf(data.open, data.ended);
  const scopeTotal = data.ended + data.open.length;
  // The list's full size where the counts give it exactly (text and branch filters: unknown until read).
  const listTotal = searched.trim() || branchId ? undefined
    : status === "" ? scopeTotal : status === "completed" ? data.ended : data.open.filter((trip) => trip.status === status).length;
  const activeTrip = data.open.find((trip) => trip.id === data.activeTripId) ?? null;
  const setTripActive = access?.setTripActive;
  // The chosen vehicle's cards first, the others below them. Leaving the others out emptied the list for a vehicle
  // without an open card, without saying why (user report 2026-12-26). A card brings its own vehicle.
  const vehicleCards = data.start.cards.filter((card) => card.vehicleId === vehicleId);
  const otherCards = data.start.cards.filter((card) => card.vehicleId !== vehicleId);

  // Keeps the field camera/tracking provider in step with the trip state shown here.
  useEffect(() => { setTripActive?.(data.activeTripId !== null); }, [data.activeTripId, setTripActive]);

  // Never while offline: a failed refresh would navigate away and stop tracking (QA-GPS-01).
  useSafeRefresh(REFRESH_MS, { live: data.activeTripId === null });

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (destination === "") {
      setError(text.chooseDestination);
      document.getElementById("trip-destination")?.focus();
      return;
    }
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    // Location (and Camera) are asked for only now, when the trip is started (user decision 2026-12-22).
    setError(null);
    const ready = await access?.prepareTrip();
    if (!ready?.ok) return setError(ready?.message ?? text.needLocation);
    const fix = ready.fix;
    const [type, id] = destination.split(":");
    startTransition(async () => {
      const zone = data.start.destinations.find((item) => item.type === type && item.id === id);
      const result = await startTrip({
        destination: { type, id },
        origin: { lat: fix.lat, lng: fix.lng },
        vehicleId,
        cardId,
        expectedArrival: values.expectedArrival ?? "",
      }, {
        plate: data.start.vehicles.find((vehicle) => vehicle.id === vehicleId)?.plate ?? null, vehicleId: vehicleId || null, destination: zone?.name ?? null,
        cardNumber: data.start.cards.find((card) => card.id === cardId)?.number ?? null,
      }).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined }));
      if (!result.ok) {
        access?.cancelTripStart();
        return setError(result.message ?? text.errors[result.error]);
      }
      setError(null);
      setVehicleId("");
      setCardId("");
      setDestination("");
      toast.show(result.saved && offline ? offline.copy.saved.toast : text.started);
      refresh(true);
    });
  }

  async function end() {
    if (!activeTrip) return;
    if (!(await confirm({ title: text.end, message: text.endConfirm, confirmLabel: text.end, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      // Without a connection the call itself fails: said here, instead of replacing the page (QA 2026-12-24).
      const result = await endTrip(activeTrip).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined }));
      if (!result.ok) return setError(result.message ?? text.errors[result.error]);
      setError(null);
      toast.show(result.saved && offline ? offline.copy.saved.toast : text.ended);
      refresh(true);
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

  const cardOption = (card: (typeof data.start.cards)[number]) => {
    const plate = data.start.vehicles.find((vehicle) => vehicle.id === card.vehicleId)?.plate;
    return <option key={card.id} value={card.id}>MC-{card.number}{plate ? ` · ${plate}` : ""}</option>;
  };

  const places = [...data.start.destinations.filter((zone) => zone.type === "branch"), ...data.start.destinations.filter((zone) => zone.type === "center")];
  const vehicleAt = data.start.vehicles.findIndex((vehicle) => vehicle.id === vehicleId);
  const chooseVehicle = (id: string) => { setVehicleId(id); setCardId(""); };

  /** The destination and the vehicle are pressed on their pictures (user request 2026-12-30). */
  const startForm = (
    <form className="fleet-filters" onSubmit={(event) => void start(event)} aria-busy={pending || access?.locating || undefined}>
      <FormDraft name="trip.start" state={{ vehicleId, cardId, destination }} restore={(draft) => {
        setVehicleId(draft.vehicleId);
        setCardId(draft.cardId);
        if (places.some((zone) => `${zone.type}:${zone.id}` === draft.destination)) setDestination(draft.destination);
      }} />
      <TileField id="trip-destination" label={text.destination} required messages={messages} chosenAt={places.findIndex((zone) => `${zone.type}:${zone.id}` === destination)}
        tiles={places.map((zone) => {
          const value = `${zone.type}:${zone.id}`;
          return <Tile key={value} picture={zone.type === "branch" ? <BranchPicture /> : <WorkshopPicture internal />} name={tx(zone.name)} chosen={value === destination} onPress={() => { setDestination(value); setError(null); }} />;
        })}>
        <input type="hidden" name="destination" value={destination} />
      </TileField>
      <TileField id="trip-vehicle" label={text.vehicle} messages={messages} chosenAt={vehicleAt + 1}
        tiles={[
          <Tile key="none" picture={<NonePicture />} name={text.noVehicle} chosen={vehicleId === ""} onPress={() => chooseVehicle("")} />,
          ...data.start.vehicles.map((vehicle) => (
            <Tile key={vehicle.id} picture={<CarPicture />} name={vehicle.plate} note={vehicle.description ? tx(vehicle.description) : null} chosen={vehicle.id === vehicleId} onPress={() => chooseVehicle(vehicle.id)} />
          )),
        ]} />
      <label className="field compact">
        {text.card}
        <select className="select" value={cardId} onChange={(event) => {
          const value = event.currentTarget.value;
          setCardId(value);
          const card = data.start.cards.find((option) => option.id === value);
          if (card) setVehicleId(card.vehicleId);
        }}>
          <option value="">{text.noCard}</option>
          {vehicleCards.length > 0 ? <optgroup label={text.cardsOfVehicle}>{vehicleCards.map(cardOption)}</optgroup> : null}
          {vehicleId && otherCards.length > 0 ? <optgroup label={text.cardsOfOthers}>{otherCards.map(cardOption)}</optgroup> : otherCards.map(cardOption)}
        </select>
        {vehicleId && vehicleCards.length === 0 ? <small className="field-hint" role="status">{text.vehicleHasNoCard}</small> : null}
      </label>
      <label className="field compact">
        {text.expectedArrival}
        <input className="input" name="expectedArrival" type="datetime-local" aria-describedby="fleet-arrival-hint" />
      </label>
      <div className="fleet-filter-action">
        <button type="submit" className="btn primary" disabled={pending || access?.locating} aria-busy={pending || access?.locating || undefined}>{pending ? copy.common.saving : text.start}</button>
      </div>
      <p className="hint fleet-form-hint" id="fleet-arrival-hint">
        {text.expectedArrivalHint} {text.cardAdvanceNote} {access?.locating ? text.locating : ""}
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
        <Card as="article" kind="content" span compact title={text.startTitle} description={text.startDescription} actions={activeTrip ? <button type="button" className="btn danger" onClick={() => void end()} disabled={pending}>{text.end}</button> : null}>{activeTrip ? (
            <p className="notice tone-info fleet-panel-note">{text.activeNote}{tripNumber(activeTrip)} → {tx(activeTrip.destination) ?? "—"}</p>
          ) : data.start.destinations.length === 0 ? (
            <p className="notice fleet-panel-note">{text.noDestinations}</p>
          ) : startForm}{error ? <p className="notice tone-danger fleet-panel-note" role="alert">{error}</p> : null}</Card>
      ) : null}

      <Card as="article" span><div className="fleet-filters">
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
              {data.branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
            </select>
          </label>
          <span className="fleet-result-count" aria-live="polite">{fill(text.shown, { count: format.number(trips.length) })}</span>
        </div>{scopeTotal === 0 ? (
          <div className="empty-state centered"><strong>{text.emptyTitle}</strong><p>{text.emptyDescription}</p></div>
        ) : list.loading ? (
          <div className="empty-state centered" role="status" aria-busy="true">
            {list.failed && !list.pending ? (
              <>
                <strong role="alert">{messages.loadMore.failed}</strong>
                <button type="button" className="btn secondary compact" onClick={list.more}>{messages.loadMore.label}</button>
              </>
            ) : (
              <><span className="load-more-spinner" aria-hidden="true" /><strong>{messages.loadMore.loading}</strong></>
            )}
          </div>
        ) : trips.length === 0 ? (
          <div className="empty-state centered"><strong>{text.noMatches}</strong></div>
        ) : (
          <>
            <div className="fleet-trip-list" id="my-trips-list">
              {trips.map((trip) => {
                const eta = arrival(trip);
                return (
                  <article className="fleet-trip-card" key={trip.id}>
                    <div className="fleet-trip-vehicle">
                      <span className="icon-tile tone-brand" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 10h18v9H3zM5 10l2-6h10l2 6M6 19v2m12-2v2" /></svg></span>
                      <div>
                        <strong>{[trip.plate ?? text.noVehicle, trip.traveler].filter(Boolean).join(" · ")}</strong>
                        <OnDevice record={trip} />
                        <small>
                          {[tx(trip.vehicleDescription), trip.number > 0 ? `TR-${trip.number}` : null, trip.isMine ? text.mine : null].filter(Boolean).join(" · ")}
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
                      <span>{tx(trip.origin) ?? text.startPoint}</span>
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
                      <span>{tx(trip.destination) ?? "—"}</span>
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
            {list.hasMore ? (
              <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} pending={list.pending} failed={list.failed} controls="my-trips-list"
                shown={listTotal !== undefined ? format.number(trips.length) : undefined} total={listTotal !== undefined ? format.number(listTotal) : undefined} />
            ) : null}
          </>
        )}</Card>
      {confirmNode}
      {toast.node}
    </>
  );
}
