"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { photoLimit, type PhotoKind, type PhotoPhase, type WorkError, type WorkReport } from "@/features/work/model";
import { CameraCapture, cameraSupported } from "@/components/media/camera-capture";
import { compressImage } from "@/components/media/compress-image";
import { PhotoPreview } from "@/components/media/photo-preview";
import { useLocalReport, useRecord, type Sent } from "@/components/offline/use-local";
import type { Messages } from "@/i18n/types";
import { CameraIcon, CloseIcon, PlusIcon } from "./task-icons";

/** Uploads one photo of the Worker's task in progress: to a side of it, or the plate's. */
export async function uploadTaskPhoto(reportId: string, phase: PhotoKind, photo: Blob): Promise<{ ok: true; count: number } | { ok: false; error: WorkError }> {
  if (photo.size > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const data = new FormData();
  data.set("phase", phase);
  data.set("photo", photo, "photo.jpg");
  try {
    const response = await fetch(`/api/work-reports/${reportId}/photos`, { method: "POST", body: data, credentials: "same-origin" });
    const body = (await response.json().catch(() => ({}))) as { error?: WorkError; count?: number };
    if (!response.ok || typeof body.count !== "number") return { ok: false, error: body.error ?? "failed" };
    return { ok: true, count: body.count };
  } catch {
    return { ok: false, error: "failed" };
  }
}

/**
 * Photos of a task in progress, uploaded one by one as soon as they are chosen (the finish dialog and
 * the active task card). More can be added while earlier ones are still uploading: they wait their turn. `setError` receives the message to show, or null.
 */
export function useTaskPhotos(report: WorkReport, messages: Messages, setError: (message: string | null) => void) {
  const copy = messages.monitor.work;
  // With offline work on, a photo is safe once it is on the device, and is shown from there until the server has it.
  const record = useRecord();
  const local = useLocalReport(report);
  const [counts, setCounts] = useState<Record<PhotoPhase, number>>({ before: report.beforePhotoUrls.length, after: report.afterPhotoUrls.length });
  const [previews, setPreviews] = useState<Record<PhotoPhase, string[]>>({ before: report.beforePhotoUrls, after: report.afterPhotoUrls });
  const [uploading, setUploading] = useState<{ phase: PhotoPhase; done: number; total: number } | null>(null);
  const localUrls = useRef<string[]>([]);
  useEffect(() => () => localUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  const queue = useRef<Promise<void>>(Promise.resolve());
  const progress = useRef({ done: 0, total: 0 });
  /** Photos stored or waiting per side, so photos added during an upload keep to the limit. */
  const taken = useRef<Record<PhotoPhase, number>>({ before: report.beforePhotoUrls.length, after: report.afterPhotoUrls.length });

  /** Resolves when these photos are done. */
  function addPhotos(phase: PhotoPhase, files: File[]): Promise<void> {
    // Photos on the device that the server does not have yet count too.
    const used = Math.max(taken.current[phase], record ? local[phase === "before" ? "beforePhotoUrls" : "afterPhotoUrls"].length : 0);
    const accepted = files.slice(0, Math.max(0, photoLimit(report.minPhotos[phase]) - used));
    if (accepted.length === 0) return queue.current;
    if (progress.current.total === 0) setError(null);
    taken.current[phase] = used + accepted.length;
    progress.current.total += accepted.length;
    setUploading({ phase, ...progress.current });
    queue.current = queue.current.then(() => upload(phase, accepted));
    return queue.current;
  }

  /** Every photo the type asks for is there and none is on its way; asked after `addPhotos`, when `counts` may still be older. */
  function allTaken(): boolean {
    const has = (phase: PhotoPhase) => Math.max(taken.current[phase], counts[phase]);
    return progress.current.total === 0 && has("before") >= report.minPhotos.before && has("after") >= report.minPhotos.after;
  }

  /** This side has its photos, and none is on its way. */
  const isFull = (phase: PhotoPhase) => progress.current.total === 0 && Math.max(taken.current[phase], counts[phase]) >= report.minPhotos[phase];

  async function upload(phase: PhotoPhase, files: File[]) {
    let stopped = false;
    for (const file of files) {
      if (!stopped) {
        const blob = await compressImage(file).catch(() => null);
        if (record && blob) {
          await keep(phase, blob);
          progress.current.done += 1;
          setUploading({ phase, ...progress.current });
          continue;
        }
        const result = blob ? await uploadTaskPhoto(report.id, phase, blob) : { ok: false as const, error: "invalidFile" as const };
        if (blob && result.ok) {
          const url = URL.createObjectURL(blob);
          localUrls.current.push(url);
          setCounts((current) => ({ ...current, [phase]: result.count }));
          setPreviews((current) => ({ ...current, [phase]: [...current[phase], url] }));
        } else if (!result.ok) {
          taken.current[phase] -= 1;
          setError(copy.errors[result.error]);
          stopped = result.error === "notActive" || result.error === "tooManyPhotos";
        }
      } else {
        taken.current[phase] -= 1;
      }
      progress.current.done += 1;
      setUploading({ phase, ...progress.current });
    }
    if (progress.current.done >= progress.current.total) {
      progress.current = { done: 0, total: 0 };
      setUploading(null);
    }
  }

  /** Resolves when the photo is on the device; a refusal by the server is shown when it comes. */
  function keep(phase: PhotoPhase, blob: Blob): Promise<void> {
    if (blob.size > PHOTO_MAX_BYTES) {
      taken.current[phase] -= 1;
      setError(copy.errors.tooLarge);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      void record!([{ kind: "work.photo", entityId: report.id, payload: { phase }, files: [{ field: "photo", blob, name: "photo.jpg" }], label: report.vehicle }], { onStored: resolve })
        .catch((): Sent => ({ ok: false, error: "failed", details: null }))
        .then((sent) => {
          if (!sent.ok) {
            taken.current[phase] -= 1;
            setError(sent.message ?? copy.errors[(sent.error in copy.errors ? sent.error : "failed") as WorkError]);
          }
          resolve();
        });
    });
  }

  if (record) {
    const urls = { before: local.beforePhotoUrls, after: local.afterPhotoUrls };
    return { counts: { before: urls.before.length, after: urls.after.length }, previews: urls, uploading, addPhotos, allTaken, isFull };
  }
  return { counts, previews, uploading, addPhotos, allTaken, isFull };
}

const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];

const COARSE_POINTER = "(pointer: coarse)";
function watchPointer(onChange: () => void) {
  const query = window.matchMedia(COARSE_POINTER);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

type PickerOptions = Readonly<{
  messages: Messages;
  /** Title of the camera. `shot`: how many photos the side has so far, with those just taken. */
  title: string | ((shot: number) => string);
  /** Photos needed; 0 or null = optional. */
  min: number | null;
  count: number;
  /** Most photos; null = no limit. */
  max: number | null;
  disabled?: boolean;
  /** One photo, after which the camera closes by itself. */
  single?: boolean;
  /** Drawn over the camera's preview. */
  overlay?: ReactNode;
  /** `camera`: taken with the app's own camera, not chosen from the device. */
  onFiles: (files: File[], camera: boolean) => void;
}>;

/**
 * Taking or choosing photos, whatever the picker looks like. On a phone or tablet a press opens the app's
 * camera, which stays open to take photos one after another until "Done"
 * (user request 2026-12-26: the phone's own camera asked to confirm each photo
 * and went back to the page). Elsewhere, and where the camera cannot open,
 * photos are dropped or chosen, several at once. `input` and `camera` are drawn by the caller; a `<label htmlFor={inputId} onClick={openCamera}>` opens them.
 */
export function usePhotoPicker({ messages, title, min, count, max, disabled, single = false, overlay, onFiles }: PickerOptions) {
  const copy = messages.monitor.work;
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const coarse = useSyncExternalStore(watchPointer, () => window.matchMedia(COARSE_POINTER).matches, () => false);
  const [cameraOpen, setCameraOpen] = useState(false);
  /** The camera could not open on this device: the phone's own picker is used from then on. */
  const [cameraFailed, setCameraFailed] = useState(false);
  const [shots, setShots] = useState<{ file: File; url: string }[]>([]);
  const shotsRef = useRef<{ file: File; url: string }[]>([]);
  useEffect(() => () => shotsRef.current.forEach((shot) => URL.revokeObjectURL(shot.url)), []);
  const required = min !== null && min > 0;
  const blocked = Boolean(disabled) || (max !== null && count >= max);
  /** Photos of the last choice that were over the limit: said, not dropped in silence. */
  const [leftOut, setLeftOut] = useState(0);

  function take(list: FileList | null | undefined) {
    const chosen = [...(list ?? [])].filter((file) => ACCEPTED.includes(file.type));
    const files = chosen.slice(0, max === null ? undefined : Math.max(0, max - count));
    setLeftOut(chosen.length - files.length);
    if (files.length > 0) onFiles(files, false);
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    take(event.currentTarget.files);
    event.currentTarget.value = "";
  }

  function openCamera(event: MouseEvent<HTMLElement>) {
    if (blocked || !coarse || cameraFailed || !cameraSupported()) return;
    // Instead of the phone's own camera, which the label would open.
    event.preventDefault();
    setCameraOpen(true);
  }

  function keepShots(next: { file: File; url: string }[]) {
    shotsRef.current = next;
    setShots(next);
  }

  function removeShot(url: string) {
    URL.revokeObjectURL(url);
    keepShots(shotsRef.current.filter((shot) => shot.url !== url));
  }

  /** "Done", or the camera closed for any other reason (page hidden, camera taken away): the photos taken are kept. */
  function closeCamera() {
    setCameraOpen(false);
    const taken = shotsRef.current;
    keepShots([]);
    taken.forEach((shot) => URL.revokeObjectURL(shot.url));
    if (taken.length > 0) onFiles(taken.map((shot) => shot.file), true);
  }

  const total = count + shots.length;
  const full = max !== null && total >= max;
  const titleAt = (shot: number) => (typeof title === "string" ? title : title(shot));

  const drop = {
    onDragOver: (event: DragEvent<HTMLElement>) => { event.preventDefault(); if (!blocked) setDragging(true); },
    onDragLeave: () => setDragging(false),
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setDragging(false);
      if (!blocked) take(event.dataTransfer.files);
    },
  };

  const input = <input ref={inputRef} id={inputId} className="sr-only" type="file" accept={ACCEPTED.join(",")} capture="environment" multiple={!single} onChange={choose} disabled={blocked} />;
  const camera = (
    <CameraCapture
      open={cameraOpen}
      continuous={!single}
      highResolution
      title={titleAt(total)}
      messages={messages}
      overlay={overlay}
      captureLabel={copy.capture}
      cancelLabel={single ? messages.fleet.common.cancel : fill(copy.captureDone, { count: shots.length })}
      captureDisabled={full}
      onCapture={(file) => {
        if (single) onFiles([file], true);
        else if (max === null || count + shotsRef.current.length < max) keepShots([...shotsRef.current, { file, url: URL.createObjectURL(file) }]);
      }}
      onChooseFile={() => inputRef.current?.click()}
      onClose={closeCamera}
      onProblem={() => { setCameraFailed(true); inputRef.current?.click(); }}
      guidance={single ? undefined : <div className="camera-shots">
        <p role="status">{full ? (required ? fill(copy.captureComplete, { count: total }) : copy.captureLimit) : shots.length === 0 ? copy.captureEmpty : required ? fill(copy.photosProgress, { count: total, min: min ?? 0 }) : fill(copy.photosCount, { count: total })}</p>
        <div className="camera-shots-strip">
          {shots.map((shot, index) => (
            <figure key={shot.url} className="work-photo-thumb">
              <PhotoPreview messages={messages} photos={shots.map((each, at) => ({ src: each.url, alt: `${titleAt(count + at)} ${count + at + 1}` }))} index={index} />
              <button type="button" className="work-photo-remove" onClick={() => removeShot(shot.url)} aria-label={fill(copy.removePhoto, { n: count + index + 1 })}><CloseIcon size={14} /></button>
            </figure>
          ))}
        </div>
      </div>}
    />
  );

  return { inputId, openCamera, drop, dragging, blocked, leftOut, touch: coarse && !cameraFailed, input, camera };
}

type FieldProps = Readonly<{
  messages: Messages;
  /** Dropzone heading, e.g. "Add photos before starting". */
  title: string;
  /** Photos needed on this side, exactly this many; 0 = optional. null = task type not chosen yet. */
  min: number | null;
  count: number;
  previews: readonly string[];
  /** Requirement line (always shown when given, so the layout never shifts). */
  hint?: string;
  /** Most photos on this side; null = no limit. Defaults to the number needed (`photoLimit`). */
  max?: number | null;
  busyLabel: string | null;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  /** Only for photos not uploaded yet (the Start form); uploaded photos cannot be removed. */
  onRemove?: (index: number) => void;
}>;

/**
 * The app's one photo box (user decision 2026-12-13: the Worker's design,
 * used by every photo upload; the Worker's own task card draws its photos larger, `task-card-photos.tsx`). Photos are taken or chosen by
 * `usePhotoPicker`. The requirement and
 * count lines always keep their space. The chosen photos show inside the box itself, after a tile that adds
 * more (user request 2026-12-29); the tile goes once the side is full.
 */
export function TaskPhotoField({ messages, title, min, count, previews, hint, max = photoLimit(min), busyLabel, disabled, onFiles, onRemove }: FieldProps) {
  const copy = messages.monitor.work;
  const { inputId, openCamera, drop, dragging, blocked, leftOut, touch, input, camera } = usePhotoPicker({ messages, title, min, count, max, disabled, onFiles });
  const required = min !== null && min > 0;
  const hasPhotos = previews.length > 0;
  const reachedMax = max !== null && count >= max;
  const over = max !== null && onRemove ? Math.max(0, count - max) : 0;
  const limitNote = over > 0 ? fill(copy.photosOver, { max: max ?? 0, count: over }) : reachedMax && leftOut > 0 ? fill(copy.photosLeftOut, { max: max ?? 0, count: leftOut }) : null;
  const status = required ? fill(copy.photosProgress, { count, min: min ?? 0 }) : min === 0 ? `${fill(copy.photosCount, { count })} · ${copy.optional}` : fill(copy.photosCount, { count });

  return (
    <div className="task-photos-field">
      <div
        className={`task-drop${dragging ? " is-dragging" : ""}${blocked ? " is-disabled" : ""}${hasPhotos ? " has-photos" : ""}`}
        {...drop}
      >
        <label htmlFor={inputId} className="task-drop-main" onClick={openCamera}>
          <span className="task-drop-camera"><CameraIcon size={28} /></span>
          <strong>
            {title}{required ? <> <span className="required">*</span></> : null}
          </strong>
          {hasPhotos ? null : <span>{busyLabel ?? (touch ? copy.captureHint : copy.dropHint)}</span>}
          <small className={`task-drop-meta${(required && count < (min ?? 0)) || limitNote ? " is-short" : ""}`} role={limitNote ? "status" : undefined}>
            {limitNote ? `${status} · ${limitNote}` : hint ? `${status} · ${hint}` : status}
          </small>
          {hasPhotos ? null : <small className="task-drop-meta">{max === null || required ? copy.dropFormatsAny : fill(copy.dropFormats, { max })}</small>}
        </label>
        {input}
        {hasPhotos ? (
          <div className="work-photo-grid" role="group" aria-label={`${title}: ${copy.previewPhotos}`}>
            {reachedMax && busyLabel === null ? null : (
              <label htmlFor={inputId} className="task-drop-add" aria-hidden="true" onClick={openCamera}>
                <PlusIcon size={22} /><span>{busyLabel ?? copy.addPhotos}</span>
              </label>
            )}
            {previews.map((src, index) => (
              <figure key={src} className="work-photo-thumb">
                <PhotoPreview messages={messages} photos={previews.map((each, at) => ({ src: each, alt: `${title} ${at + 1}` }))} index={index} />
                {onRemove ? (
                  <button type="button" className="work-photo-remove" onClick={() => onRemove(index)} disabled={disabled} aria-label={fill(copy.removePhoto, { n: index + 1 })}><CloseIcon size={14} /></button>
                ) : null}
              </figure>
            ))}
          </div>
        ) : (
          <label htmlFor={inputId} className="task-drop-art" aria-hidden="true" onClick={openCamera}>
            <span className="task-drop-art-back" />
            <span className="task-drop-art-front"><span className="task-drop-sun" /><span className="task-drop-hill" /></span>
            <span className="task-drop-plus"><PlusIcon size={22} /></span>
          </label>
        )}
      </div>
      {camera}
    </div>
  );
}
