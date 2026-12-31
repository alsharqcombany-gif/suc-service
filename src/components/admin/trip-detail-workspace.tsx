"use client";

import { readOrKept } from "@/features/offline/client/reads";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { useMemo, useState, useSyncExternalStore, useTransition, type FormEvent, type ReactNode } from "react";
import { LiveCameraViewer } from "@/components/admin/live-camera-viewer";
import { TripDetailMap } from "@/components/admin/trip-detail-map";
import type { UploadedPhoto } from "@/features/photos/model";
import { fetchTripDetail, saveTripNote } from "@/features/tracking/actions";
import { distanceM } from "@/features/tracking/geo";
import { formatDuration, readDiagnosticsEnabled } from "@/features/tracking/diagnostics";
import type { TrackStats } from "@/features/tracking/geo";
import type { TripDetail } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { BackIcon } from "@/components/fleet/modal-icons";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { VoiceNote } from "@/components/media/voice-note";
import { PhotoPreview } from "@/components/media/photo-preview";
import { CloseTripButton } from "@/components/admin/close-trip-button";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Admin trip detail for one tracked supervisor (opened from "Contact" on Trips),
 * laid out like the trip detail page of the Admin prototype. Refreshes every 15 s.
 */

type Props = Readonly<{ messages: Messages; locale: Locale; userId: string; initial: TripDetail; photos: UploadedPhoto[] | null; /** Trips list path, e.g. `/ar/admin/trips`. */ tripsPath: string; /** The viewer may close a trip open for more than 3 hours (`trips:close`). */ canCloseTrip?: boolean }>;

const REFRESH_MS = 15_000;
const noSubscription = () => () => undefined;
const NOTE_MAX = 1000;

const ICONS = {
  person: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
  phone: <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />,
  vehicle: <path d="M3 10h18v10H3zM5 10l2-6h10l2 6M7 14h3M14 14h3M7 20v2M17 20v2" />,
  pin: <><path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  gauge: <><path d="M4 16a8 8 0 1 1 16 0" /><path d="m12 16 4-5" /></>,
} as const;

function Icon({ name }: Readonly<{ name: keyof typeof ICONS }>) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>;
}

function InfoCard({ icon, label, value, tone, children }: Readonly<{ icon: keyof typeof ICONS; label: string; value: ReactNode; tone?: string; children?: ReactNode }>) {
  return (
    <div className={`trip-detail-card${tone ? ` ${tone}` : ""}`}>
      <span className="trip-detail-card-icon"><Icon name={icon} /></span>
      <div className="trip-detail-card-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        {children}
      </div>
    </div>
  );
}

/** GPS diagnostics (`?gps-diagnostics=1`): what the path filter hid from the stored points. */
function StoredPathStats({ stats, copy }: Readonly<{ stats: TrackStats; copy: Messages["gpsDiagnostics"] }>) {
  const c = copy.stored;
  const rows: [string, string][] = [
    [c.stored, String(stats.total)],
    [c.drawn, String(stats.kept)],
    [c.lowAccuracy, String(stats.lowAccuracy)],
    [c.jumps, String(stats.jumps)],
    [c.outOfOrder, String(stats.outOfOrder)],
    [c.confirmed, String(stats.confirmedJumps)],
    [c.maxGap, formatDuration(stats.maxGapMs, copy.duration)],
  ];
  return (
    <div className="trip-detail-diagnostics" role="note">
      <strong>{c.title}</strong>
      <p>{c.note}</p>
      <dl className="gps-diagnostics-grid">
        {rows.map(([label, value]) => (<div key={label} className="gps-diagnostics-row"><dt>{label}</dt><dd>{value}</dd></div>))}
      </dl>
    </div>
  );
}

export function TripDetailWorkspace({ messages, locale, userId, initial, photos, tripsPath, canCloseTrip = false }: Props) {
  const tx = useContentText();
  const copy = messages.tripDetail;
  const live = messages.gpsTrackingLive;
  const [data, setData] = useState<TripDetail>(initial);
  // Trip reason (Driver trips, 2026-12-12), in the viewer's language; "other" shows the written reason.
  const reason = data.tripPurpose === "other" ? tx(data.tripPurposeNote) ?? messages.driver.trips.purposes.other : data.tripPurpose ? messages.driver.trips.purposes[data.tripPurpose] : null;
  const diagnostics = useSyncExternalStore(noSubscription, readDiagnosticsEnabled, () => false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [note, setNote] = useState("");
  const [noteMessage, setNoteMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, startSaving] = useTransition();
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE }), [locale]);
  const dateTimeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", timeZone: SAUDI_TIME_ZONE }), [locale]);

  const refresh = async () => {
    const result = await readOrKept(`trip:${userId}`, () => fetchTripDetail(userId)).catch(() => null);
    if (result?.ok) {
      setData(result.data);
      setRefreshFailed(false);
    } else {
      setRefreshFailed(true);
    }
  };

  // Read every 15 s, whatever the live connection, and at once when this person's trip changes. One read at a
  // time: a slow answer delays the next read instead of queuing more behind it.
  useLiveUpdates(["trips"], refresh, {
    match: (signal) => !signal.refs || signal.refs.includes(userId), baseMs: REFRESH_MS, liveMs: REFRESH_MS, minGapMs: 2_000,
  });

  const { person } = data;
  const now = Date.parse(data.generatedAt);
  const longTripId = data.tripId && data.tripStartedAt && now - Date.parse(data.tripStartedAt) >= TRACKING_CONFIG.staleTripHours * 3_600_000 ? data.tripId : null;
  const current = person.lat !== null && person.lng !== null ? { lat: person.lat, lng: person.lng } : null;
  const route = person.tripRoute;
  const total = route ? distanceM(route.start, route.end) : null;
  const remainingM = route && current ? distanceM(current, route.end) : null;
  const fraction = total !== null && remainingM !== null ? (total < 1 ? 1 : Math.min(1, Math.max(0, 1 - remainingM / total))) : null;
  const speed = person.speedKmh;
  const etaAt = remainingM !== null && speed !== null && speed >= 5 ? now + (remainingM / 1000 / speed) * 3_600_000 : null;
  const tone = person.deviated ? "tone-danger" : person.status === "active" || person.status === "stationary" ? "tone-success" : person.status === "signal_lost" || person.status === "gps_off" || person.status === "connection_lost" ? "tone-warning" : person.status === "denied" ? "tone-danger" : "tone-neutral";
  const destination = tx(person.tripDestination) ?? copy.destination;
  const percent = fraction !== null ? Math.round(fraction * 100) : null;

  function addNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = note.trim();
    if (!body || body.length > NOTE_MAX) {
      setNoteMessage({ ok: false, text: copy.noteInvalid });
      return;
    }
    startSaving(async () => {
      const result = await saveTripNote(userId, body).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setNoteMessage({ ok: false, text: result.error === "invalid" ? copy.noteInvalid : copy.noteFailed });
        return;
      }
      setNote("");
      setNoteMessage({ ok: true, text: copy.noteSaved });
      await refresh();
    });
  }

  // The traveler's own role (Supervisor, Worker, Driver), never assumed (2026-12-10).
  const roleName = person.role ? messages.navigation.roles[person.role] : copy.person;
  const mapTitle = copy.mapTitle.replace("{role}", roleName);

  return (
    <div className="trip-detail">
      <div className="trip-detail-top">
        <a className="btn secondary sm" href={tripsPath}>
          <BackIcon />{copy.back}
        </a>
        <a className="btn primary sm" href={`${tripsPath}/${encodeURIComponent(userId)}/history`}>{copy.history}</a>
      </div>
      <h1 className="sr-only">{copy.heading.replace("{name}", person.name)}</h1>
      {longTripId ? (
        <div className="notice tone-warning trip-detail-long" role="status">
          <span>{fill(messages.operations.closeTrip.late, { hours: TRACKING_CONFIG.staleTripHours, auto: TRACKING_CONFIG.autoCloseTripHours })}</span>
          {canCloseTrip ? <CloseTripButton messages={messages} tripId={longTripId} onClosed={() => void refresh()} /> : null}
        </div>
      ) : null}
      {refreshFailed ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}

      <Card className="trip-detail-summary" aria-label={copy.heading.replace("{name}", person.name)}><div className="trip-detail-row">
          <InfoCard icon="person" label={roleName} value={person.branch ? `${person.name} · ${tx(person.branch)}` : person.name} />
          <InfoCard icon="phone" label={copy.phone} value={data.phone ? <bdi dir="ltr">{data.phone}</bdi> : copy.notRegistered} />
          <InfoCard icon="vehicle" label={copy.vehicle} value={[data.vehicle, tx(data.vehicleDescription)].filter(Boolean).join(" · ") || copy.noVehicle} />
          <InfoCard icon="pin" label={copy.route} value={person.tripDestination ? `${live.tripStart} ← ${tx(person.tripDestination)}` : copy.noTrip}>
            {reason ? <small className="trip-detail-card-note">{fill(messages.driver.trips.purposeLine, { reason })}</small> : null}
            <VoiceNote url={data.tripPurposeVoiceUrl} gone={data.tripPurposeVoiceGone} label={messages.driver.trips.purpose} messages={messages} />
          </InfoCard>
        </div><div className="trip-detail-row">
          <InfoCard icon="vehicle" label={copy.progress} value={percent !== null ? `${percent}%` : "—"}>
            <div className="trip-detail-progress">
              <small>{live.tripStart}</small>
              <div className="trip-detail-progress-track" role="progressbar" aria-label={copy.progress} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
                <i className={person.deviated ? "is-late" : ""} style={{ inlineSize: `${percent ?? 0}%` }} />
                {percent !== null ? <b style={{ insetInlineStart: `${percent}%` }} aria-hidden="true"><Icon name="vehicle" /></b> : null}
              </div>
              <small>{destination}</small>
            </div>
          </InfoCard>
          <InfoCard icon="clock" tone="is-warm" label={copy.eta} value={etaAt !== null ? timeFormat.format(new Date(etaAt)) : "—"}>
            <small>{copy.etaHint}</small>
          </InfoCard>
          <InfoCard icon="gauge" tone="is-green" label={copy.speed} value={speed !== null ? live.speedValue.replace("{speed}", String(speed)) : "—"}>
            <small>{person.lastSeenAt ? live.lastSeen.replace("{time}", timeFormat.format(new Date(person.lastSeenAt))) : copy.speedHint}</small>
          </InfoCard>
          <InfoCard icon="pin" tone="is-blue" label={copy.remaining} value={remainingM !== null ? copy.kmValue.replace("{km}", (remainingM / 1000).toFixed(remainingM < 10_000 ? 1 : 0)) : "—"}>
            <small>{copy.remainingHint}</small>
          </InfoCard>
        </div></Card>

      <div className="trip-detail-grid">
        <Card kind="content" className="trip-detail-map-panel" titleId="trip-detail-map-title" title={mapTitle} description={route ? copy.mapDescription : copy.mapDescriptionNoTrip} actions={<span className={`status ${tone}`}>{person.deviated ? live.deviated : person.status === "active" ? copy.live : live.statuses[person.status]}</span>} aria-labelledby="trip-detail-map-title"><div className="trip-detail-map">
            <TripDetailMap label={mapTitle} name={person.name} destinationLabel={destination} current={current} path={data.path} route={route ? { start: route.start, end: route.end } : null} tone={tone} />
          </div>{diagnostics ? <StoredPathStats stats={data.pathStats} copy={messages.gpsDiagnostics} /> : null}</Card>

        <div className="trip-detail-side">
          <LiveCameraViewer userId={userId} name={person.name} roleName={roleName} locale={locale} messages={messages} />

          {photos && photos.length > 0 ? (
            <Card titleId="trip-detail-photos-title" title={messages.liveCamera.recentPhotos} description={copy.photosDescription.replace("{role}", roleName)} actions={<span className="status tone-brand">{copy.photosCount.replace("{count}", String(photos.length))}</span>} aria-labelledby="trip-detail-photos-title"><ul className="trip-detail-photos">
                {photos.map((photo) => (
                  <li key={photo.id}>
                    {photo.url ? (
                      <PhotoPreview messages={messages} photos={[{ src: photo.url, alt: copy.photoAlt.replace("{time}", dateTimeFormat.format(new Date(photo.createdAt))) }]} index={0} lazy />
                    ) : null}
                    <time dateTime={photo.createdAt}>{dateTimeFormat.format(new Date(photo.createdAt))}</time>
                  </li>
                ))}
              </ul></Card>
          ) : null}

          <Card kind="content" titleId="trip-detail-notes-title" title={copy.notesTitle} description={copy.notesDescription} actions={<span className={`status ${person.tripDestination ? "tone-success" : "tone-neutral"}`}>{person.tripDestination ? live.onTrip : live.noTrip}</span>} aria-labelledby="trip-detail-notes-title"><form className="trip-detail-note-form" onSubmit={addNote}>
              <label className="sr-only" htmlFor="trip-note">{copy.noteLabel}</label>
              <textarea id="trip-note" className="input" rows={3} maxLength={NOTE_MAX} placeholder={copy.notePlaceholder} value={note} onChange={(event) => setNote(event.target.value)} />
              <button className="btn primary" type="submit" disabled={saving} aria-busy={saving || undefined}>{copy.addNote}</button>
            </form>{noteMessage ? <p className={noteMessage.ok ? "trip-detail-note-ok" : "trip-detail-note-error"} role={noteMessage.ok ? "status" : "alert"}>{noteMessage.text}</p> : null}{data.notes.length === 0 ? <p className="trip-detail-note-empty">{copy.noNotes}</p> : (
              <ol className="trip-detail-notes">
                {data.notes.map((item) => (
                  <li key={item.id}>
                    <p>{tx(item.body)}</p>
                    <small><strong>{item.authorName}</strong> · <time dateTime={item.createdAt}>{dateTimeFormat.format(new Date(item.createdAt))}</time></small>
                  </li>
                ))}
              </ol>
            )}</Card>
        </div>
      </div>
    </div>
  );
}
