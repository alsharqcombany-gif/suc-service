"use client";

import { useEffect, useRef, useState, useSyncExternalStore, useTransition, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { CameraIcon, CancelIcon } from "@/components/fleet/modal-icons";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { endFieldTrip, fetchCardPhotos, startFieldTrip } from "@/features/tracking/actions";
import type { PhotoCard, PhotoError, UploadedPhoto } from "@/features/photos/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import type { SupervisorFieldData } from "@/features/tracking/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useViewOnly } from "@/components/layout/view-only";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  field: SupervisorFieldData | null;
  cards: PhotoCard[] | null;
}>;

const MAX_EDGE_PX = 1600;

/** Downscales and re-encodes a photo to JPEG on the device (smaller uploads, EXIF stripped). */
async function toJpeg(source: CanvasImageSource & { width?: number; height?: number }, width: number, height: number): Promise<Blob | null> {
  const scale = Math.min(1, MAX_EDGE_PX / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
}

export function FieldOperationsPanel({ locale, messages, field, cards }: Props) {
  const copy = messages.fieldPanel;
  const access = useFieldAccess();
  const router = useRouter();
  const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: "short" });

  // ── Trip ──
  const [destination, setDestination] = useState("");
  const [tripError, setTripError] = useState<string | null>(null);
  const [tripPending, startTripTransition] = useTransition();
  // Viewing another account: no trip start (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const trip = field?.trip ?? null;
  const setTripActive = access?.setTripActive;
  const setPhotoCameraOpen = access?.setPhotoCameraOpen;

  useEffect(() => {
    setTripActive?.(trip !== null);
  }, [trip, setTripActive]);

  function startTrip() {
    const fix = access?.fix;
    if (!fix) {
      setTripError(copy.needLocation);
      return;
    }
    const [type, id] = destination.split(":");
    startTripTransition(async () => {
      const result = await startFieldTrip({ type, id }, { lat: fix.lat, lng: fix.lng });
      if (result.ok) {
        setTripError(null);
        router.refresh();
      } else {
        setTripError(copy.tripErrors[result.error]);
      }
    });
  }

  function endTrip() {
    startTripTransition(async () => {
      const result = await endFieldTrip();
      if (result.ok) {
        setTripError(null);
        router.refresh();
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
  const [cameraStarting, setCameraStarting] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Bumped whenever the camera must close: a request still waiting for permission is then discarded. */
  const cameraSession = useRef(0);
  const cameraDialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!cardId) return;
    let cancelled = false;
    void fetchCardPhotos(cardId).then((result) => {
      if (!cancelled) setPhotos(result.ok ? result.photos : []);
    });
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

  /**
   * The camera is on only while the preview dialog is open: every track is
   * stopped and detached on capture, cancel, Escape, a hidden or closed page,
   * and unmount, so the device camera (and its indicator) turns off.
   */
  function stopCamera() {
    cameraSession.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraStarting(false);
    setCameraOpen(false);
  }

  async function openCamera() {
    // One camera at a time: a second tap must not open a stream nobody stops.
    if (streamRef.current || cameraStarting) return;
    setPhotoMessage(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhotoMessage({ tone: "danger", text: copy.cameraUnavailable });
      fileRef.current?.click();
      return;
    }
    const session = ++cameraSession.current;
    setCameraStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if (session !== cameraSession.current || document.visibilityState !== "visible") {
        // Closed, hidden, or unmounted while waiting for permission.
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      // The camera was taken away (another app, unplugged): close the preview.
      stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => { if (streamRef.current === stream) stopCamera(); }));
      setCameraOpen(true);
    } catch {
      if (session === cameraSession.current) {
        setPhotoMessage({ tone: "danger", text: access?.camera === "denied" ? messages.fieldAccess.cameraDenied : copy.cameraUnavailable });
      }
    } finally {
      if (session === cameraSession.current) setCameraStarting(false);
    }
  }

  // The live camera (during a trip) pauses while the photo camera is starting or open.
  useEffect(() => {
    setPhotoCameraOpen?.(cameraOpen || cameraStarting);
  }, [cameraOpen, cameraStarting, setPhotoCameraOpen]);
  useEffect(() => () => setPhotoCameraOpen?.(false), [setPhotoCameraOpen]);

  useEffect(() => {
    const dialog = cameraDialogRef.current;
    if (!dialog) return;
    if (cameraOpen) {
      if (!dialog.open) dialog.showModal();
      if (videoRef.current && streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [cameraOpen]);

  // Never leave the camera on in the background or after leaving the page.
  useEffect(() => {
    const release = () => {
      cameraSession.current += 1;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") {
        release();
        setCameraStarting(false);
        setCameraOpen(false);
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", release);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, []);

  async function capture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    // toJpeg draws the frame synchronously; the camera is off before encoding and upload.
    const encoding = toJpeg(video, video.videoWidth, video.videoHeight);
    stopCamera();
    const blob = await encoding;
    if (blob) await upload(blob);
  }

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const bitmap = await createImageBitmap(file);
      const blob = await toJpeg(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      if (blob) await upload(blob);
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
    <article className="panel span-all field-operations-panel" aria-labelledby="field-operations-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="field-operations-title">{copy.title}</h2>
          <p>{copy.description}</p>
        </div>
      </header>
      {field === null || cards === null ? (
        <p className="notice tone-danger field-operations-error" role="alert">{copy.loadError}</p>
      ) : null}
      <div className="field-operations-grid">
        <section className="field-operations-section" aria-labelledby="field-tracking-title">
          <h3 id="field-tracking-title">{copy.trackingTitle}</h3>
          <p>
            {fix
              ? copy.lastFix.replace("{time}", timeFormat.format(fix.at)).replace("{accuracy}", fix.accuracyM === null ? "—" : String(Math.round(fix.accuracyM)))
              : copy.noFix}
          </p>
          {access && access.status !== "active" && access.status !== "starting" && access.status !== "unsupported" && access.status !== "denied" ? (
            <button className="btn secondary sm" type="button" onClick={access.requestAccess}>{messages.fieldAccess.enable}</button>
          ) : null}
        </section>

        <section className="field-operations-section" aria-labelledby="field-trip-title">
          <h3 id="field-trip-title">{copy.tripTitle}</h3>
          {trip ? (
            <>
              <p><strong>{copy.tripActive.replace("{destination}", trip.destination ?? "—")}</strong></p>
              {trip.startedAt ? <p>{copy.tripStartedAt.replace("{time}", timeFormat.format(new Date(trip.startedAt)))}</p> : null}
              <button className="btn secondary" type="button" onClick={endTrip} disabled={tripPending} aria-busy={tripPending || undefined}>{copy.endTrip}</button>
            </>
          ) : (field?.destinations.length ?? 0) === 0 ? (
            <p>{copy.noDestinations}</p>
          ) : (
            <>
              <p>{copy.tripDescription}</p>
              <label className="field">
                <span className="field-label">{copy.destinationLabel}</span>
                <select className="select" value={destination} onChange={(event) => setDestination(event.target.value)}>
                  <option value="" disabled>{copy.chooseDestination}</option>
                  {field?.destinations.map((zone) => (
                    <option key={`${zone.type}:${zone.id}`} value={`${zone.type}:${zone.id}`}>
                      {zone.name} · {messages.gpsTrackingLive[zone.type]}
                    </option>
                  ))}
                </select>
              </label>
              {viewOnly ? null : <button className="btn primary" type="button" onClick={startTrip} disabled={!destination || tripPending} aria-busy={tripPending || undefined}>{copy.startTrip}</button>}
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
              <label className="field">
                <span className="field-label">{copy.cardLabel}</span>
                <select className="select" value={cardId} onChange={(event) => { setPhotos(null); setPhotoMessage(null); setCardId(event.target.value); }}>
                  <option value="" disabled>{copy.chooseCard}</option>
                  {cards?.map((card) => (
                    <option key={card.id} value={card.id}>{[card.title, card.plate, card.branch].filter(Boolean).join(" · ")}</option>
                  ))}
                </select>
              </label>
              <div className="field-photo-actions">
                <button className="btn primary" type="button" onClick={() => void openCamera()} disabled={!cardId || uploading || cameraStarting} aria-busy={cameraStarting || undefined}>{copy.takePhoto}</button>
                <button className="btn secondary" type="button" onClick={() => fileRef.current?.click()} disabled={!cardId || uploading}>{copy.chooseFile}</button>
                <input ref={fileRef} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => void onFileChosen(event)} tabIndex={-1} aria-hidden="true" />
              </div>
              {uploading ? <p role="status">{copy.uploading}</p> : null}
              {photoMessage ? <p className={`notice tone-${photoMessage.tone}`} role={photoMessage.tone === "danger" ? "alert" : "status"}>{photoMessage.text}</p> : null}
              {cardId && photos !== null ? (
                photos.length === 0 ? <p>{copy.noPhotos}</p> : (
                  <div className="field-photo-grid" aria-label={copy.recentPhotos}>
                    {photos.map((photo) => photo.url ? (
                      // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL from private storage
                      <img key={photo.id} src={photo.url} alt={`${copy.recentPhotos} — ${timeFormat.format(new Date(photo.createdAt))}`} loading="lazy" />
                    ) : null)}
                  </div>
                )
              ) : null}
            </>
          )}
        </section>
      </div>

      <dialog
        ref={cameraDialogRef}
        className="modal-card fleet-modal field-camera-dialog"
        aria-labelledby="field-camera-title"
        onCancel={(event) => { event.preventDefault(); stopCamera(); }}
        onClose={() => { if (streamRef.current) stopCamera(); }}
      >
        <ModalHeader titleId="field-camera-title" title={copy.cameraPreview} icon={<CameraIcon />} />
        <div className="modal-body">
          <video ref={videoRef} className="field-camera-video" playsInline muted aria-label={copy.cameraPreview} />
          <ModalActions>
            <button className="btn primary" type="button" onClick={() => void capture()}><CameraIcon />{copy.capture}</button>
            <button className="btn secondary" type="button" onClick={stopCamera}><CancelIcon />{copy.cancel}</button>
          </ModalActions>
        </div>
      </dialog>
    </article>
  );
}

/** No external store to follow: `useSyncExternalStore` is used only to tell hydration from later renders. */
function subscribeNever(): () => void {
  return () => {};
}
