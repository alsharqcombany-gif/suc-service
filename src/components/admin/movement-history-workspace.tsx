"use client";

import { readOrKept } from "@/features/offline/client/reads";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "@/components/offline/router";
import { useServerView } from "@/components/offline/server-link";
import { MovementHistoryMap } from "@/components/admin/movement-history-map";
import { fetchHistoryRoute } from "@/features/tracking/actions";
import { formatDuration } from "@/features/tracking/diagnostics";
import { groupTripsByDay, type HistoryTrip } from "@/features/tracking/history";
import type { HistoryRoute, MovementHistory } from "@/features/tracking/server";
import { REPORT_TIME_ZONE, formatDayKey, riyadhDateKey } from "@/features/reports/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { BackIcon } from "@/components/fleet/modal-icons";
import { TRIP_PURPOSES, type TripPurpose } from "@/features/trips/model";
import { Card } from "@/components/layout/card";
import { VoiceNote } from "@/components/media/voice-note";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Admin movement history for one person: recorded trips of a month grouped by
 * day (sidebar) and the selected trip's stored GPS route (map). Months change
 * through the URL (server-loaded); routes of other trips load on selection.
 */

type Props = Readonly<{ messages: Messages; locale: Locale; userId: string; history: MovementHistory; /** Trips list path, e.g. `/ar/admin/trips`. */ tripsPath: string }>;

type RouteState = Readonly<{ status: "ready"; route: HistoryRoute } | { status: "loading" } | { status: "error" }>;

const ICONS = {
  route: <><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  chevron: <path d="m9 6 6 6-6 6" />,
  map: <><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z" /><path d="M9 4v14M15 6v14" /></>,
} as const;

function Icon({ name }: Readonly<{ name: keyof typeof ICONS }>) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>;
}

const fill = (template: string, values: Record<string, string | number>) =>
  Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, String(value)), template);

export function MovementHistoryWorkspace({ messages, locale, userId, history, tripsPath }: Props) {
  const tx = useContentText();
  const copy = messages.movementHistory;
  // Trip reason (Driver trips, 2026-12-12) in the viewer's language; "other" shows the written reason.
  const reasonOf = (trip: HistoryTrip): string | null => trip.purpose === "other" ? tx(trip.purposeNote) ?? messages.driver.trips.purposes.other
    : (TRIP_PURPOSES as readonly string[]).includes(trip.purpose ?? "") ? messages.driver.trips.purposes[trip.purpose as TripPurpose] : null;
  const durationCopy = messages.gpsDiagnostics.duration;
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const mapRef = useRef<HTMLElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(history.initialRoute?.tripId ?? null);
  const [routes, setRoutes] = useState<Record<string, RouteState>>(() =>
    history.initialRoute ? { [history.initialRoute.tripId]: { status: "ready", route: history.initialRoute } } : {});

  const days = useMemo(() => groupTripsByDay(history.trips), [history.trips]);
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: REPORT_TIME_ZONE }), [locale]);
  const monthFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: REPORT_TIME_ZONE }), [locale]);
  const now = Date.parse(history.generatedAt);
  const base = `${tripsPath}/${encodeURIComponent(userId)}`;

  const selected = history.trips.find((trip) => trip.id === selectedId) ?? null;
  const routeState = selectedId ? routes[selectedId] : undefined;

  // Keep the selection in the URL so a reload or a shared link opens the same trip.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("month", history.month.key);
    if (selectedId) url.searchParams.set("trip", selectedId);
    else url.searchParams.delete("trip");
    window.history.replaceState(window.history.state, "", url);
  }, [selectedId, history.month.key]);

  async function loadRoute(tripId: string) {
    setRoutes((current) => ({ ...current, [tripId]: { status: "loading" } }));
    const result = await readOrKept(`route:${tripId}`, () => fetchHistoryRoute(userId, tripId)).catch(() => null);
    setRoutes((current) => ({ ...current, [tripId]: result?.ok ? { status: "ready", route: result.route } : { status: "error" } }));
  }

  function select(trip: HistoryTrip) {
    setSelectedId(trip.id);
    const known = routes[trip.id];
    if (!known || known.status === "error") void loadRoute(trip.id);
    // On narrow screens the map sits above the list: bring it into view.
    if (window.matchMedia("(max-width: 1100px)").matches) mapRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const openView = useServerView();
  function goToMonth(key: string | null) {
    if (!key) return;
    const href = `${base}/history?month=${key}`;
    openView(href, () => startNavigation(() => router.push(href)));
  }

  const monthTitle = monthFormat.format(history.month.start + 15 * 24 * 60 * 60_000);
  const durationOf = (trip: HistoryTrip) => formatDuration((trip.endedAt ? Date.parse(trip.endedAt) : now) - Date.parse(trip.startedAt), durationCopy);
  const distanceOf = (meters: number | null) => (meters === null ? copy.noDistance : messages.tripDetail.kmValue.replace("{km}", (meters / 1000).toFixed(meters < 10_000 ? 2 : 1)));
  const timeRange = (trip: HistoryTrip) => `${timeFormat.format(new Date(trip.startedAt))} – ${trip.endedAt ? timeFormat.format(new Date(trip.endedAt)) : copy.inProgress}`;
  const tripTitle = (trip: HistoryTrip) => (trip.number !== null ? fill(copy.tripNumber, { number: trip.number }) : copy.title);
  const route = routeState?.status === "ready" ? routeState.route : null;

  let mapOverlay: { text: string; busy?: boolean; retry?: boolean } | null = null;
  if (!selected) mapOverlay = { text: history.trips.length === 0 ? copy.emptyTitle : copy.mapEmpty };
  else if (!routeState || routeState.status === "loading") mapOverlay = { text: copy.mapLoading, busy: true };
  else if (routeState.status === "error") mapOverlay = { text: copy.mapError, retry: true };
  else if (routeState.route.retention === "expired") mapOverlay = { text: fill(copy.routeExpired, { days: history.retentionDays }) };
  else if (routeState.route.path.length === 0) mapOverlay = { text: copy.mapNoPoints };

  return (
    <div className="movement-history">
      <div className="trip-detail-top">
        <a className="btn secondary sm" href={base}>
          <BackIcon />{copy.back}
        </a>
      </div>
      <h1 className="sr-only">{fill(copy.heading, { name: history.person.name })}</h1>

      <div className="movement-history-layout">
        <Card as="aside" kind="content" className="movement-history-sidebar" aria-labelledby="movement-history-title" aria-busy={navigating || undefined}><header className="movement-history-head">
            <div>
              <h2 id="movement-history-title">{copy.title}</h2>
              <p>{history.person.branch ? `${history.person.name} · ${tx(history.person.branch)}` : history.person.name}</p>
            </div>
            <span className="status tone-brand">{fill(copy.tripsCount, { count: history.trips.length })}</span>
          </header><nav className="movement-history-month" aria-label={copy.monthLabel}>
            <button type="button" className="icon-btn sm movement-history-prev" onClick={() => goToMonth(history.month.previous)} disabled={!history.month.previous || navigating} aria-label={copy.previousMonth} title={copy.previousMonth}>
              <Icon name="chevron" />
            </button>
            <strong aria-live="polite">{monthTitle}</strong>
            <button type="button" className="icon-btn sm movement-history-next" onClick={() => goToMonth(history.month.next)} disabled={!history.month.next || navigating} aria-label={copy.nextMonth} title={copy.nextMonth}>
              <Icon name="chevron" />
            </button>
          </nav><div className="movement-history-scroll">
            {navigating ? (
              <div className="movement-history-loading" role="status">
                <span className="sr-only">{copy.loading}</span>
                {[0, 1, 2].map((index) => <i key={index} aria-hidden="true" />)}
              </div>
            ) : days.length === 0 ? (
              <div className="empty-state centered movement-history-empty">
                <strong>{copy.emptyTitle}</strong>
                <p>{copy.emptyDescription}</p>
                {history.month.previous ? <button type="button" className="btn secondary sm" onClick={() => goToMonth(history.month.previous)}>{copy.previousMonth}</button> : null}
              </div>
            ) : (
              <>
                {history.limited ? <p className="notice tone-warning movement-history-notice" role="status">{fill(copy.limited, { count: history.trips.length })}</p> : null}
                {days.map((day) => (
                  <section key={day.key} className="movement-history-day" aria-labelledby={`history-day-${day.key}`}>
                    <h3 id={`history-day-${day.key}`}>
                      <span>{formatDayKey(day.key, locale, { weekday: "long", day: "numeric", month: "long" })}</span>
                      <small>{fill(copy.tripsCount, { count: day.trips.length })}</small>
                    </h3>
                    <ul className="movement-history-cards">
                      {day.trips.map((trip) => {
                        const active = trip.id === selectedId;
                        return (
                          <li key={trip.id}>
                            <button type="button" className={`movement-history-card${active ? " selected" : ""}`} aria-pressed={active} onClick={() => select(trip)}>
                              <span className="movement-history-card-top">
                                <span className="trip-live-icon"><Icon name="route" /></span>
                                <span className="trip-live-copy">
                                  <strong>{tripTitle(trip)}</strong>
                                  <small>{formatDayKey(day.key, locale)} · <bdi>{timeRange(trip)}</bdi></small>
                                </span>
                                {trip.endedAt ? null : <span className="status tone-success sm">{copy.inProgress}</span>}
                              </span>
                              <span className="movement-history-card-route">
                                <span>{copy.from} <b>{tx(trip.origin) ?? copy.unknownPlace}</b></span>
                                <span>{copy.to} <b>{tx(trip.destination) ?? copy.unknownPlace}</b></span>
                                {reasonOf(trip) ? <span>{messages.driver.trips.purpose}: <b>{reasonOf(trip)}</b></span> : null}
                              </span>
                              <span className="movement-history-card-stats">
                                <span><Icon name="clock" /> {copy.duration}: <b>{durationOf(trip)}</b></span>
                                <span><Icon name="route" /> {copy.distance}: <b>{trip.routeExpired ? copy.routeExpiredShort : distanceOf(trip.distanceM)}</b></span>
                              </span>
                            </button>
                            {trip.purposeVoiceUrl || trip.purposeVoiceGone ? (
                              <div className="movement-history-card-voice"><VoiceNote url={trip.purposeVoiceUrl ?? null} gone={trip.purposeVoiceGone} label={messages.driver.trips.purpose} messages={messages} /></div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </>
            )}
            <p className="movement-history-retention">{fill(copy.retentionNote, { days: history.retentionDays })}</p>
          </div></Card>

        <Card kind="content" className="movement-history-map-panel" titleId="movement-history-map-title" title={selected ? tripTitle(selected) : copy.mapLabel} description={selected ? `${formatDayKey(riyadhDateKey(Date.parse(selected.startedAt)), locale)} · ${timeRange(selected)}` : copy.description} actions={selected ? (
              <span className="movement-history-map-stats">
                <span className="status tone-neutral no-dot">{durationOf(selected)}</span>
                <span className="status tone-brand no-dot">{selected.routeExpired ? copy.routeExpiredShort : distanceOf(selected.distanceM)}</span>
              </span>
            ) : null} ref={mapRef} aria-labelledby="movement-history-map-title"><div className="movement-history-map">
            <MovementHistoryMap
              label={copy.mapLabel}
              routeKey={route?.tripId ?? null}
              path={route?.path ?? []}
              ended={selected?.endedAt !== null}
              startLabel={copy.startMarker}
              endLabel={selected?.endedAt ? copy.endMarker : copy.currentMarker}
            />
            {mapOverlay ? (
              <div className={`movement-history-overlay${mapOverlay.busy ? " is-busy" : ""}`} role={mapOverlay.retry ? "alert" : "status"}>
                <Icon name="map" />
                <p>{mapOverlay.text}</p>
                {mapOverlay.retry && selectedId ? <button type="button" className="btn secondary sm" onClick={() => void loadRoute(selectedId)}>{copy.retry}</button> : null}
              </div>
            ) : null}
            {route?.retention === "partial" ? <p className="notice tone-warning movement-history-map-note" role="status">{fill(copy.routePartial, { days: history.retentionDays })}</p> : null}
            {route?.truncated ? <p className="notice tone-warning movement-history-map-note" role="status">{fill(copy.truncated, { count: route.pointCount })}</p> : null}
          </div>{route && route.path.length > 0 ? (
            <footer className="movement-history-legend">
              <span><i className="is-start" aria-hidden="true" /> {copy.startMarker}</span>
              <span><i className={selected?.endedAt ? "is-end" : "is-current"} aria-hidden="true" /> {selected?.endedAt ? copy.endMarker : copy.currentMarker}</span>
              <span>{fill(copy.points, { count: route.pointCount })}</span>
            </footer>
          ) : null}</Card>
      </div>
    </div>
  );
}
