"use client";

import { inBothLanguages } from "@/features/translation/model";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { DEFAULT_DELAY_SETTINGS } from "@/features/delays/model";
import { speedVerdict } from "@/features/tracking/speed-limits";
import { useMemo, useState, useTransition } from "react";
import { GpsLiveMap } from "@/components/admin/gps-live-map";
import { fetchLiveTracking, saveGeofence } from "@/features/tracking/actions";
import { distanceM } from "@/features/tracking/geo";
import type { LivePerson, LiveTracking, ZoneRecord } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { TabBar } from "@/components/layout/tabs";
import { useContentText } from "@/components/i18n/content-text";

/** Speed display thresholds (the stored road settings apply to incidents; the display uses the defaults). */
const ROAD = DEFAULT_DELAY_SETTINGS.road;

/** `canView` false: the account lacks `tracking:manage`; the page shows the empty state and does not poll. */
type Props = Readonly<{ messages: Messages; locale: Locale; initial: LiveTracking | null; canView: boolean; /** Trips list path, e.g. `/ar/admin/trips`. */ tripsPath: string; /** The geofence editor tab (`tracking:geofences`); the server checks every save again. */ canEditZones?: boolean }>;

const REFRESH_MS = 15_000;

type Progress = Readonly<{ remainingM: number; fraction: number; etaAt: number | null }>;

/** Distance left to the trip destination, share of the planned line done, and ETA from the last speed. */
function tripProgress(person: LivePerson, now: number): Progress | null {
  if (!person.tripRoute || person.lat === null || person.lng === null) return null;
  const { start, end } = person.tripRoute;
  const total = distanceM(start, end);
  const remainingM = distanceM({ lat: person.lat, lng: person.lng }, end);
  const fraction = total < 1 ? 1 : Math.min(1, Math.max(0, 1 - remainingM / total));
  const speed = person.speedKmh;
  const etaAt = speed !== null && speed >= 5 ? now + (remainingM / 1000 / speed) * 3_600_000 : null;
  return { remainingM, fraction, etaAt };
}

export function GpsTrackingWorkspace({ messages, locale, initial, canView, tripsPath, canEditZones = false }: Props) {
  const tx = useContentText();
  const copy = messages.gpsTracking;
  const live = messages.gpsTrackingLive;
  const [data, setData] = useState<LiveTracking | null>(initial);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [view, setView] = useState<"live" | "zones">("live");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  const select = (userId: string) => {
    setSelectedId(userId);
    setFocusKey((key) => key + 1);
  };
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE }), [locale]);

  // A trip that starts or ends shows at once; positions are read every 15 s, whatever the live connection.
  // One read at a time: a slow answer delays the next read instead of queuing more behind it.
  useLiveUpdates(["trips"], async () => {
    const result = await fetchLiveTracking().catch(() => null);
    if (result?.ok) {
      setData(result.data);
      setRefreshFailed(false);
    } else {
      setRefreshFailed(true);
    }
  }, { enabled: canView, baseMs: REFRESH_MS, liveMs: REFRESH_MS, minGapMs: 2_000, wideGapMs: 5_000 });

  const duration = (seconds: number) => {
    const minutes = Math.max(0, Math.floor(seconds / 60));
    return minutes < 60
      ? live.durationMinutes.replace("{m}", String(minutes))
      : live.durationHours.replace("{h}", String(Math.floor(minutes / 60))).replace("{m}", String(minutes % 60));
  };

  const people = useMemo(() => data?.people ?? [], [data]);
  const now = data ? Date.parse(data.generatedAt) : 0;
  // A stationary supervisor is still tracked live.
  const activeCount = people.filter((person) => person.status === "active" || person.status === "stationary").length;
  const statuses = [...new Set(people.map((person) => person.status))];
  const branches = [...new Set(people.flatMap((person) => (person.branch ? [person.branch] : [])))].sort((a, b) => a.localeCompare(b, locale));
  const needle = query.trim().toLocaleLowerCase();
  const visible = people.filter((person) => (!statusFilter || person.status === statusFilter)
    && (!branchFilter || person.branch === branchFilter)
    && (!needle || [person.name, inBothLanguages(person.branch, tx), inBothLanguages(person.tripDestination, tx), person.role ? messages.navigation.roles[person.role] : null].some((field) => field?.toLocaleLowerCase().includes(needle))));
  const tone = (status: string) => status === "active" || status === "stationary" ? "tone-success" : status === "signal_lost" || status === "gps_off" || status === "connection_lost" ? "tone-warning" : status === "denied" ? "tone-danger" : "tone-neutral";
  const personTone = (person: LivePerson) => person.deviated ? "tone-danger" : tone(person.status);
  const describe = (person: LivePerson) => [
    live.statuses[person.status],
    person.lastSeenAt ? live.lastSeen.replace("{time}", timeFormat.format(new Date(person.lastSeenAt))) : null,
  ].filter(Boolean).join(" · ");

  return (
    <section className="gps-tracking-layout" aria-label={copy.mapTitle}>
      <Card as="aside" kind="content" className="gps-people-panel" aria-labelledby="gps-people-title">{!canView ? (
          <>
            <header className="panel-head">
              <div className="panel-title">
                <h2 id="gps-people-title">{copy.peopleTitle}</h2>
                <p>{copy.noLocationsDescription}</p>
              </div>
            </header>
            <div className="empty-state centered gps-people-empty">
              <strong>{copy.noLocationsTitle}</strong>
              <p>{copy.sourcePendingDescription}</p>
            </div>
          </>
        ) : <>
        <header className="trip-live-head">
          <h2 id="gps-people-title">{view === "live" ? live.sidebarTitle : live.zonesTab}</h2>
          <p>{view === "live" ? live.shownCount.replace("{count}", String(visible.length)) : live.zonesDescription}</p>
        </header>
        {canEditZones ? <TabBar idPrefix="gps-view" className="fill gps-view-tabs" label={copy.mapTitle} tabs={[{ key: "live", label: live.liveTab, controls: null }, { key: "zones", label: live.zonesTab, controls: null }]} active={view} onSelect={setView} /> : null}
        {data === null ? (
          <div className="empty-state centered gps-people-empty" role="alert">
            <strong>{live.loadErrorTitle}</strong>
            <p>{live.refreshError}</p>
          </div>
        ) : view === "zones" && canEditZones ? (
          <ZoneEditor messages={messages} zones={data.zones} onSaved={(zones) => setData((current) => current && { ...current, zones })} />
        ) : (
          <>
            <div className="trip-live-filters">
              <label className="search-control trip-live-search">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
                <span className="sr-only">{live.searchLabel}</span>
                <input type="search" placeholder={live.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" />
              </label>
              <div>
                <select className="input" aria-label={live.statusFilter} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="">{live.allStatuses}</option>
                  {statuses.map((status) => <option key={status} value={status}>{live.statuses[status]}</option>)}
                </select>
                <select className="input" aria-label={live.branchFilter} value={branchFilter} onChange={(event) => setBranchFilter(event.target.value)}>
                  <option value="">{live.allBranches}</option>
                  {branches.map((branch) => <option key={branch} value={branch}>{tx(branch)}</option>)}
                </select>
              </div>
            </div>
            <div className="trip-live-summary" role="status">
              <i className={activeCount > 0 ? "is-live" : ""} aria-hidden="true" />
              <strong>{activeCount}</strong> {live.activeNow}
            </div>
            <div className="gps-live-scroll">
              {refreshFailed ? <p className="notice tone-warning gps-live-notice" role="status">{live.refreshError}</p> : null}
              {people.length === 0 ? (
                <div className="empty-state centered gps-people-empty">
                  <strong>{live.noPeopleTitle}</strong>
                  <p>{live.noPeopleDescription}</p>
                </div>
              ) : visible.length === 0 ? (
                <p className="gps-events-empty trip-live-empty">{live.noResults}</p>
              ) : (
                <ul className="trip-live-cards">
                  {visible.map((person) => {
                    const progress = tripProgress(person, now);
                    const selected = person.userId === selectedId;
                    return (
                      <li key={person.userId}>
                        <article
                          className={`trip-live-card${selected ? " selected" : ""}`}
                          tabIndex={0}
                          aria-current={selected || undefined}
                          aria-label={`${person.name} · ${live.statuses[person.status]}`}
                          onClick={() => select(person.userId)}
                          onKeyDown={(event) => {
                            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                              event.preventDefault();
                              select(person.userId);
                            }
                          }}
                        >
                          <div className="trip-live-card-top">
                            <span className="trip-live-icon" aria-hidden="true">
                              <svg viewBox="0 0 24 24"><path d="M3 10h18v10H3zM5 10l2-6h10l2 6M7 14h3M14 14h3M7 20v2M17 20v2" /></svg>
                            </span>
                            <span className="trip-live-copy">
                              <strong>{person.branch ? `${person.name} · ${tx(person.branch)}` : person.name}</strong>
                              {person.role ? <small>{messages.navigation.roles[person.role]}</small> : null}
                              <small>{person.tripDestination ? `${live.tripStart} ← ${tx(person.tripDestination)}` : live.noTrip}</small>
                            </span>
                            <span className={`status ${personTone(person)}`}>{person.deviated ? live.deviated : live.statuses[person.status]}</span>
                            {person.tripDestination ? <span className="status tone-success">{live.onTrip}</span> : null}
                            <a
                              className="trip-contact-button"
                              href={`${tripsPath}/${encodeURIComponent(person.userId)}`}
                              onClick={(event) => event.stopPropagation()}
                            >
                              {live.contact}
                            </a>
                          </div>
                          {progress ? (
                            <>
                              <div className="trip-live-route">
                                <span>{live.remaining.replace("{km}", (progress.remainingM / 1000).toFixed(progress.remainingM < 10_000 ? 1 : 0))}</span>
                                {progress.etaAt !== null ? <b>{duration((progress.etaAt - now) / 1000)}</b> : null}
                              </div>
                              <div className="trip-live-progress" role="progressbar" aria-label={live.remaining.replace("{km}", (progress.remainingM / 1000).toFixed(progress.remainingM < 10_000 ? 1 : 0))} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress.fraction * 100)}>
                                <i className={person.deviated ? "is-late" : ""} style={{ inlineSize: `${Math.round(progress.fraction * 100)}%` }} />
                              </div>
                            </>
                          ) : null}
                          <div className="trip-live-bottom">
                            <span>{live.lastSpeed} <strong className={speedVerdict(person.speedKmh, person.speedLimitKmh, ROAD.speedToleranceKmh, ROAD.criticalOverKmh) === "ok" || person.speedLimitKmh === null ? undefined : "is-over"}>{person.speedKmh === null ? "—" : person.speedLimitKmh !== null ? live.speedWithLimit.replace("{speed}", String(person.speedKmh)).replace("{limit}", String(person.speedLimitKmh)) : live.speedValue.replace("{speed}", String(person.speedKmh))}</strong></span>
                            {progress?.etaAt != null
                              ? <span>{live.eta} <strong>{timeFormat.format(new Date(progress.etaAt))}</strong></span>
                              : person.lastSeenAt ? <span>{live.lastSeen.replace("{time}", timeFormat.format(new Date(person.lastSeenAt)))}</span> : null}
                          </div>
                          {person.stopDurationS !== null || person.insideZones.length > 0 || (person.lat !== null && person.lng !== null) ? (
                            <div className="trip-live-meta">
                              {person.stopDurationS !== null ? <span className="status tone-warning">{live.stopFor.replace("{duration}", duration(person.stopDurationS))}</span> : null}
                              {person.insideZones.length > 0 ? <span>{live.inZone.replace("{zones}", person.insideZones.map((zone) => tx(zone)).join("، "))}</span> : null}
                              {person.lat !== null && person.lng !== null ? (
                                <span>
                                  {live.position.split("{coords}")[0]}
                                  <bdi dir="ltr">{`${person.lat.toFixed(5)}, ${person.lng.toFixed(5)}`}</bdi>
                                  {live.position.split("{coords}")[1]}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </article>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
        </>}</Card>

      <section className="gps-map-panel" aria-label={copy.mapTitle}>
        <GpsLiveMap
          people={people}
          zones={data?.zones ?? []}
          selectedId={selectedId}
          focusKey={focusKey}
          onSelect={select}
          label={live.mapLabel}
          fitAllLabel={live.fitAll}
          attribution={copy.mapAttribution}
          describe={describe}
          tone={personTone}
        />
        <div className="gps-map-status" role="status">
          <span className={`gps-map-status-dot${activeCount > 0 ? " is-live" : ""}`} aria-hidden="true" />
          <span>{copy.regionLabel} · {canView ? live.liveStatus.replace("{count}", String(activeCount)) : copy.sourcePendingTitle}</span>
        </div>
      </section>
    </section>
  );
}

function ZoneEditor({ messages, zones, onSaved }: Readonly<{ messages: Messages; zones: ZoneRecord[]; onSaved: (zones: ZoneRecord[]) => void }>) {
  const live = messages.gpsTrackingLive;
  if (zones.length === 0) return <div className="empty-state centered gps-people-empty"><strong>{live.noZones}</strong></div>;
  return (
    <div className="gps-live-scroll">
      <ul className="gps-zone-list">
        {zones.map((zone) => (
          <ZoneRow key={`${zone.type}:${zone.id}`} messages={messages} zone={zone} onSaved={(updated) => onSaved(zones.map((item) => (item.type === updated.type && item.id === updated.id ? updated : item)))} />
        ))}
      </ul>
    </div>
  );
}

function ZoneRow({ messages, zone, onSaved }: Readonly<{ messages: Messages; zone: ZoneRecord; onSaved: (zone: ZoneRecord) => void }>) {
  const tx = useContentText();
  const live = messages.gpsTrackingLive;
  const [lat, setLat] = useState(zone.lat?.toString() ?? "");
  const [lng, setLng] = useState(zone.lng?.toString() ?? "");
  const [radius, setRadius] = useState(zone.radiusM?.toString() ?? "");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const idBase = `zone-${zone.type}-${zone.id}`;

  const saved = (value: number | null) => value?.toString() ?? "";
  const changed = lat !== saved(zone.lat) || lng !== saved(zone.lng) || radius !== saved(zone.radiusM);

  function save() {
    startTransition(async () => {
      const result = await saveGeofence({ type: zone.type, id: zone.id, lat, lng, radius }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        const cleared = !lat.trim() && !lng.trim() && !radius.trim();
        onSaved({ ...zone, lat: cleared ? null : Number(lat), lng: cleared ? null : Number(lng), radiusM: cleared ? null : Number(radius) });
        setMessage({ ok: true, text: live.saved });
      } else {
        setMessage({ ok: false, text: live.zoneErrors[result.error] });
      }
    });
  }

  return (
    <li className="gps-zone" data-unsaved={changed || undefined}>
      <div className="gps-person-head">
        <strong>{tx(zone.name)}</strong>
        <span className="status tone-neutral">{live[zone.type]}</span>
      </div>
      <div className="gps-zone-fields">
        <label htmlFor={`${idBase}-lat`}><span>{live.latitude}</span><input id={`${idBase}-lat`} className="input" inputMode="decimal" value={lat} onChange={(event) => setLat(event.target.value)} placeholder="24.7136" dir="ltr" /></label>
        <label htmlFor={`${idBase}-lng`}><span>{live.longitude}</span><input id={`${idBase}-lng`} className="input" inputMode="decimal" value={lng} onChange={(event) => setLng(event.target.value)} placeholder="46.6753" dir="ltr" /></label>
        <label htmlFor={`${idBase}-radius`}><span>{live.radius}</span><input id={`${idBase}-radius`} className="input" inputMode="numeric" value={radius} onChange={(event) => setRadius(event.target.value)} placeholder="300" dir="ltr" /></label>
      </div>
      <div className="gps-zone-actions">
        <button className="btn primary sm" type="button" onClick={save} disabled={pending} aria-busy={pending || undefined}>{live.save}</button>
        {message ? <span className={message.ok ? "gps-zone-ok" : "gps-zone-error"} role={message.ok ? "status" : "alert"}>{message.text}</span> : null}
      </div>
    </li>
  );
}
