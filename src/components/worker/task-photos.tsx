"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { fill } from "@/components/fleet/format";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { MAX_PHOTOS, type PhotoPhase, type WorkError, type WorkReport } from "@/features/work/model";
import { compressImage } from "@/components/media/compress-image";
import type { Messages } from "@/i18n/types";
import { CameraIcon, CloseIcon, EyeIcon, PlusIcon } from "./task-icons";

/** Uploads one photo to a side of the Worker's task in progress. */
export async function uploadTaskPhoto(reportId: string, phase: PhotoPhase, photo: Blob): Promise<{ ok: true; count: number } | { ok: false; error: WorkError }> {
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
 * the active task card). `setError` receives the message to show, or null.
 */
export function useTaskPhotos(report: WorkReport, messages: Messages, setError: (message: string | null) => void) {
  const copy = messages.monitor.work;
  const [counts, setCounts] = useState<Record<PhotoPhase, number>>({ before: report.beforePhotoUrls.length, after: report.afterPhotoUrls.length });
  const [previews, setPreviews] = useState<Record<PhotoPhase, string[]>>({ before: report.beforePhotoUrls, after: report.afterPhotoUrls });
  const [uploading, setUploading] = useState<{ phase: PhotoPhase; done: number; total: number } | null>(null);
  const localUrls = useRef<string[]>([]);
  useEffect(() => () => localUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  async function addPhotos(phase: PhotoPhase, files: File[]) {
    setError(null);
    setUploading({ phase, done: 0, total: files.length });
    for (const [index, file] of files.entries()) {
      const blob = await compressImage(file).catch(() => null);
      if (!blob) {
        setError(copy.errors.invalidFile);
        setUploading({ phase, done: index + 1, total: files.length });
        continue;
      }
      const result = await uploadTaskPhoto(report.id, phase, blob);
      if (!result.ok) {
        setError(copy.errors[result.error]);
        if (result.error === "notActive" || result.error === "tooManyPhotos") break;
      } else {
        const url = URL.createObjectURL(blob);
        localUrls.current.push(url);
        setCounts((current) => ({ ...current, [phase]: result.count }));
        setPreviews((current) => ({ ...current, [phase]: [...current[phase], url] }));
      }
      setUploading({ phase, done: index + 1, total: files.length });
    }
    setUploading(null);
  }

  return { counts, previews, uploading, addPhotos };
}

type FieldProps = Readonly<{
  messages: Messages;
  /** Dropzone heading, e.g. "Add photos before starting". */
  title: string;
  /** Photos needed on this side; 0 = optional. null = task type not chosen yet. */
  min: number | null;
  count: number;
  previews: readonly string[];
  /** Requirement line (always shown when given, so the layout never shifts). */
  hint?: string;
  /** Most photos on this side; null = no limit. Defaults to the work-report limit. */
  max?: number | null;
  /** Show the "Preview photos" toggle (off where the page already shows the photos). */
  preview?: boolean;
  busyLabel: string | null;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  /** Only for photos not uploaded yet (the Start form); uploaded photos cannot be removed. */
  onRemove?: (index: number) => void;
}>;

const ACCEPTED = ["image/jpeg", "image/png", "image/webp"];

/**
 * The app's one photo picker (user decision 2026-12-13: the Worker's design,
 * used by every photo upload): a dropzone where photos are dropped, or a tap
 * opens the camera or gallery. The requirement and count lines always keep
 * their space; thumbnails open below only on "Preview photos".
 */
export function TaskPhotoField({ messages, title, min, count, previews, hint, max = MAX_PHOTOS, preview = true, busyLabel, disabled, onFiles, onRemove }: FieldProps) {
  const copy = messages.monitor.work;
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const required = min !== null && min > 0;
  const blocked = disabled || (max !== null && count >= max);
  const status = required ? fill(copy.photosProgress, { count, min: min ?? 0 }) : min === 0 ? `${fill(copy.photosCount, { count })} · ${copy.optional}` : fill(copy.photosCount, { count });

  function take(list: FileList | null | undefined) {
    const files = [...(list ?? [])].filter((file) => ACCEPTED.includes(file.type)).slice(0, max === null ? undefined : Math.max(0, max - count));
    if (files.length > 0) onFiles(files);
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    take(event.currentTarget.files);
    event.currentTarget.value = "";
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!blocked) take(event.dataTransfer.files);
  }

  return (
    <div className="task-photos-field">
      <div
        className={`task-drop${dragging ? " is-dragging" : ""}${blocked ? " is-disabled" : ""}`}
        onDragOver={(event) => { event.preventDefault(); if (!blocked) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <label htmlFor={inputId} className="task-drop-main">
          <span className="task-drop-camera"><CameraIcon size={28} /></span>
          <strong>
            {title}{required ? <> <span className="required">*</span></> : null}
          </strong>
          <span>{busyLabel ?? copy.dropHint}</span>
          <small className={`task-drop-meta${required && count < (min ?? 0) ? " is-short" : ""}`}>
            {hint ? `${status} · ${hint}` : status}
          </small>
          <small className="task-drop-meta">{max === null ? copy.dropFormatsAny : fill(copy.dropFormats, { max })}</small>
        </label>
        <input id={inputId} className="sr-only" type="file" accept={ACCEPTED.join(",")} capture="environment" multiple onChange={choose} disabled={blocked} />
        <label htmlFor={inputId} className="task-drop-art" aria-hidden="true">
          <span className="task-drop-art-back" />
          <span className="task-drop-art-front"><span className="task-drop-sun" /><span className="task-drop-hill" /></span>
          <span className="task-drop-plus"><PlusIcon size={22} /></span>
        </label>
        {preview ? <button type="button" className="task-drop-preview" onClick={() => setShowPreview((value) => !value)} disabled={previews.length === 0} aria-expanded={showPreview && previews.length > 0}>
          <EyeIcon size={18} /> {showPreview && previews.length > 0 ? copy.hidePreview : copy.previewPhotos}{previews.length > 0 ? ` (${previews.length})` : ""}
        </button> : null}
      </div>
      {preview && showPreview && previews.length > 0 ? (
        <div className="work-photo-grid">
          {previews.map((src, index) => (
            <figure key={src} className="work-photo-thumb">
              {/* Signed Storage URLs and local previews; next/image optimization does not apply. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={`${title} ${index + 1}`} />
              {onRemove ? (
                <button type="button" className="work-photo-remove" onClick={() => onRemove(index)} disabled={disabled} aria-label={fill(copy.removePhoto, { n: index + 1 })}><CloseIcon size={14} /></button>
              ) : null}
            </figure>
          ))}
        </div>
      ) : null}
    </div>
  );
}
