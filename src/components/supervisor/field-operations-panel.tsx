"use client";

import { readOrKept } from "@/features/offline/client/reads";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition, type ChangeEvent } from "react";
import { CameraCapture, cameraSupported } from "@/components/media/camera-capture";
import { compressImage } from "@/components/media/compress-image";
import { PhotoPreview } from "@/components/media/photo-preview";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { endFieldTrip, fetchCardPhotos, startFieldTrip } from "@/features/tracking/actions";
import type { PhotoCard, PhotoError, UploadedPhoto } from "@/features/photos/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import type { SupervisorFieldData } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useViewOnly } from "@/components/layout/view-only";
import { Card } from "@/components/layout/card";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { useEndTrip, useLocalFieldTrip, useRecord, useRefresh, useStartTrip } from "@/components/offline/use-local";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  field: SupervisorFieldData | null;
  cards: PhotoCard[] | null;
}>;

export function FieldOperationsPanel({ locale, messages, field, cards }: Props) {
  const tx = useContentText();
  const copy = messages.fieldPanel;
  const access = useFieldAccess();
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useRecord();
  const startOwn = useStartTrip();
  const endOwn = useEndTrip();
  const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: SAUDI_TIME_ZONE });

  // ── Trip ──
  const [destination, setDestination] = useState("");
  const [tripError, setTripError] = useState<string | null>(null);
  const [tripPending, startTripTransition] = useTransition();
  // Viewing another account: no trip start (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const trip = useLocalFieldTrip(field?.trip ?? null);
  const setTripActive = access?.setTripActive;
  const setPhotoCameraOpen = access?.setPhotoCameraOpen;

  useEffect(() => {
    setTripActive?.(trip !== null);
  }, [trip, setTripActive]);

  async function startTrip() {
    // Location (and Camera) are asked for only now, when the trip is started (user decision 2026-12-22).
    setTripError(null);
    const ready = await access?.prepareTrip();
    if (!ready?.ok) {
      setTripError(ready?.message ?? copy.needLocation);
      return;
    }
    const fix = ready.fix;
    const [type, id] = destination.split(":");
    startTripTransition(async () => {
      if (record) {
        const zone = field?.destinations.find((item) => item.type === type && item.id === id);
        const started = await startOwn({ destination: { type, id }, origin: { lat: fix.lat, lng: fix.lng } }, { destination: zone?.name ?? null });
        if (started.ok) { setTripError(null); return refresh(true); }
        access?.cancelTripStart();
        return setTripError(started.message ?? copy.tripErrors[(started.error in copy.tripErrors ? started.error : "failed") as keyof typeof copy.tripErrors]);
      }
      const result = await startFieldTrip({ type, id }, { lat: fix.lat, lng: fix.lng }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setTripError(null);
        refresh();
      } else {
        access?.cancelTripStart();
        setTripError(copy.tripErrors[result.error]);
      }
    });
  }

  function endTrip() {
    startTripTransition(async () => {
      if (record && trip) {
        const ended = await endOwn({ id: trip.id, plate: null });
        if (ended.ok) { setTripError(null); return refresh(true); }
        return setTripError(ended.message ?? copy.tripErrors[(ended.error in copy.tripErrors ? ended.error : "failed") as keyof typeof copy.tripErrors]);
      }
      const result = await endFieldTrip().catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) {
        setTripError(null);
        refresh();
      } else {
        setTripError(copy.tripErrors[result.error]);
      }
    });
  }

  // ── Photos ──
  const [cardId, setCardId] = useState("");
  const [photos, setPhotos] = useState<UploadedPhoto[] | null>(null);
  const [photoMessage, setPhotoMessage] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!cardId) return;
    let cancelled = false;
    void readOrKept(`cardPhotos:${cardId}`, () => fetchCardPhotos(cardId)).then((result) => {
      if (!cancelled) setPhotos(result.ok ? result.photos : []);
    }).catch(() => { if (!cancelled) setPhotos([]); });
    return () => { cancelled = true; };
  }, [cardId]);

  async function upload(blob: Blob) {
    if (!cardId) return;
    if (blob.size > PHOTO_MAX_BYTES) {
      setPhotoMessage({ tone: "danger", text: copy.photoErrors.tooLarge });
      return;
    }
    setUploading(true);
    setPhotoMessage(null);
    if (record && offline) {
      const at = access?.fix;
      const sent = await record([{ kind: "card.photo", payload: { cardId, ...(at ? { location: { lat: at.lat, lng: at.lng } } : {}) }, files: [{ field: "photo", blob, name: "photo.jpg" }], label: cards?.find((card) => card.id === cardId)?.plate ?? null }]).catch(() => null);
      setUploading(false);
      if (!sent?.ok) return setPhotoMessage({ tone: "danger", text: sent?.message ?? copy.photoErrors[(sent && sent.error in copy.photoErrors ? sent.error : "failed") as PhotoError] });
      const photo = sent.result.photo as UploadedPhoto | undefined;
      if (photo) setPhotos((current) => [photo, ...(current ?? [])].slice(0, 12));
      return setPhotoMessage({ tone: "success", text: sent.saved ? offline.copy.saved.photo : copy.uploaded });
    }
    const form = new FormData();
    form.set("cardId", cardId);
    form.set("photo", blob, "photo.jpg");
    const fix = access?.fix;
    if (fix) {
      form.set("lat", String(fix.lat));
      form.set("lng", String(fix.lng));
    }
    try {
      const response = await fetch("/api/maintenance-photos", { method: "POST", body: form, credentials: "same-origin" });
      const body = (await response.json().catch(() => ({}))) as { photo?: UploadedPhoto; error?: PhotoError };
      if (response.ok && body.photo) {
        setPhotos((current) => [body.photo!, ...(current ?? [])].slice(0, 12));
        setPhotoMessage({ tone: "success", text: copy.uploaded });
      } else {
        const error: PhotoError = body.error && body.error in copy.photoErrors ? body.error : "failed";
        setPhotoMessage({ tone: "danger", text: copy.photoErrors[error] });
      }
    } catch {
      setPhotoMessage({ tone: "danger", text: copy.photoErrors.failed });
    } finally {
      setUploading(false);
    }
  }

  function openCamera() {
    setPhotoMessage(null);
    // No camera preview here (e.g. not a secure page): the file picker, from this click.
    if (!cameraSupported()) {
      setPhotoMessage({ tone: "danger", text: copy.cameraUnavailable });
      fileRef.current?.click();
      return;
    }
    setCameraOpen(true);
  }

  function onCameraProblem() {
    setPhotoMessage({ tone: "danger", text: copy.cameraUnavailable });
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      await upload(await compressImage(file));
    } catch {
      setPhotoMessage({ tone: "danger", text: copy.photoErrors.invalidFile });
    }
  }

  // The tracking provider (layout) hydrates first and may already hold a fix when this streamed panel
  // hydrates; the server rendered "no fix yet", so the fix is shown from the first client update on
  // (QA 2026-12-15: hydration text mismatch on the Supervisor trips page).
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const fix = hydrated ? access?.fix ?? null : null;

  return (
    <Card as="article" kind="content" span className="field-operations-panel" titleId="field-operations-title" title={copy.title} description={copy.description} aria-labelledby="field-operations-title">{field === null || cards === null ? (
        <p className="notice tone-danger field-operations-error" role="alert">{copy.loadError}</p>
      ) : null}<div className="field-operations-grid">
        <section className="field-operations-section" aria-labelledby="field-tracking-title">
          <h3 id="field-tracking-title">{copy.trackingTitle}</h3>
          <p>
            {fix
              ? copy.lastFix.replace("{time}", timeFormat.format(fix.at)).replace("{accuracy}", fix.accuracyM === null ? "—" : String(Math.round(fix.accuracyM)))
              : copy.noFix}
          </p>
          {/* Only during a trip: access is never asked for outside one. */}
          {trip && access && access.status !== "active" && access.status !== "starting" && access.status !== "unsupported" ? (
            <button className="btn secondary sm" type="button" onClick={access.requestAccess}>{messages.fieldAccess.enable}</button>
          ) : null}
        </section>

        <section className="field-operations-section" aria-labelledby="field-trip-title">
          <h3 id="field-trip-title">{copy.tripTitle}</h3>
          {trip ? (
            <>
              <p><strong>{copy.tripActive.replace("{destination}", tx(trip.destination) ?? "—")}</strong></p>
              {trip.startedAt ? <p>{copy.tripStartedAt.replace("{time}", timeFormat.format(new Date(trip.startedAt)))}</p> : null}
              <button className="btn secondary" type="button" onClick={endTrip} disabled={tripPending} aria-busy={tripPending || undefined}>{copy.endTrip}</button>
            </>
          ) : (field?.destinations.length ?? 0) === 0 ? (
            <p>{copy.noDestinations}</p>
          ) : (
            <>
              <p>{copy.tripDescription}</p>
              <label className="field" data-fills>
                <span className="field-label">{copy.destinationLabel}</span>
                <select className="select" value={destination} onChange={(event) => setDestination(event.target.value)}>
                  <option value="" disabled>{copy.chooseDestination}</option>
                  {field?.destinations.map((zone) => (
                    <option key={`${zone.type}:${zone.id}`} value={`${zone.type}:${zone.id}`}>
                      {tx(zone.name)} · {messages.gpsTrackingLive[zone.type]}
                    </option>
                  ))}
                </select>
              </label>
              {viewOnly ? null : <button className="btn primary" type="button" onClick={() => void startTrip()} disabled={!destination || tripPending || access?.locating} aria-busy={tripPending || access?.locating || undefined}>{copy.startTrip}</button>}
            </>
          )}
          {tripError ? <p className="notice tone-danger" role="alert">{tripError}</p> : null}
        </section>

        <section className="field-operations-section" aria-labelledby="field-photos-title">
          <h3 id="field-photos-title">{copy.photosTitle}</h3>
          {(cards?.length ?? 0) === 0 ? (
            <p>{copy.noCards}</p>
          ) : (
            <>
              <p>{copy.photosDescription}</p>
              <label className="field" data-fills>
                <span className="field-label">{copy.cardLabel}</span>
                <select className="select" value={cardId} onChange={(event) => { setPhotos(null); setPhotoMessage(null); setCardId(event.target.value); }}>
                  <option value="" disabled>{copy.chooseCard}</option>
                  {cards?.map((card) => (
                    <option key={card.id} value={card.id}>{[tx(card.title), card.plate, tx(card.branch)].filter(Boolean).join(" · ")}</option>
                  ))}
                </select>
              </label>
              <div className="field-photo-actions" data-unsaved={uploading || undefined}>
                <button className="btn primary" type="button" onClick={openCamera} disabled={!cardId || uploading || cameraOpen} aria-busy={cameraOpen || undefined}>{copy.takePhoto}</button>
                <button className="btn secondary" type="button" onClick={() => fileRef.current?.click()} disabled={!cardId || uploading}>{copy.chooseFile}</button>
                <input ref={fileRef} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => void onFileChosen(event)} tabIndex={-1} aria-hidden="true" />
              </div>
              {uploading ? <p role="status">{copy.uploading}</p> : null}
              {photoMessage ? <p className={`notice tone-${photoMessage.tone}`} role={photoMessage.tone === "danger" ? "alert" : "status"}>{photoMessage.text}</p> : null}
              {cardId && photos !== null ? (
                photos.length === 0 ? <p>{copy.noPhotos}</p> : (
                  <div className="field-photo-grid" aria-label={copy.recentPhotos}>
                    {photos.flatMap((photo) => photo.url ? [{ id: photo.id, src: photo.url, alt: `${copy.recentPhotos} — ${timeFormat.format(new Date(photo.createdAt))}` }] : []).map((photo, index, shown) => (
                      <PhotoPreview key={photo.id} messages={messages} photos={shown} index={index} lazy />
                    ))}
                  </div>
                )
              ) : null}
            </>
          )}
        </section>
      </div><CameraCapture
        open={cameraOpen}
        title={copy.cameraPreview}
        messages={messages}
        onChooseFile={() => fileRef.current?.click()}
        captureLabel={copy.capture}
        cancelLabel={copy.cancel}
        onCapture={(photo) => void upload(photo)}
        onClose={() => setCameraOpen(false)}
        onProblem={onCameraProblem}
        onActiveChange={setPhotoCameraOpen}
      /></Card>
  );
}

/** No external store to follow: `useSyncExternalStore` is used only to tell hydration from later renders. */
function subscribeNever(): () => void {
  return () => {};
}
