"use client";

import { useRouter } from "@/components/offline/router";
import { useId, useRef, useState, useTransition, type ChangeEvent, type DragEvent, type ReactNode } from "react";
import { useViewOnly } from "@/components/layout/view-only";
import { compressImage } from "@/components/media/compress-image";
import { CameraIcon, PlusIcon } from "@/components/worker/task-icons";
import { AVATAR_EDGE, type AvatarError } from "@/features/avatars/model";
import type { Messages } from "@/i18n/types";

async function savePicture(image: Blob | null): Promise<AvatarError | null> {
  try {
    const body = new FormData();
    if (image) body.set("image", image, "avatar.jpg");
    const response = await fetch("/api/account/avatar", { method: image ? "POST" : "DELETE", body: image ? body : undefined, credentials: "same-origin" });
    if (response.ok) return null;
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    return (["invalidImage", "imageTooLarge"] as const).find((item) => item === error) ?? (response.status === 401 || response.status === 403 ? "forbidden" : "failed");
  } catch {
    return "failed";
  }
}

/** "Upload" / "change" and "remove" for the signed-in person's own picture; saved as soon as it is chosen.
 *  `large`: the app's photo box (`TaskPhotoField`) with a person in its drawing; once there is a picture, `avatar` takes
 *  the place of the words and the drawing inside it (user requests 2026-12-27). */
export function ProfilePictureField({ messages, hasPicture, large = false, avatar }: Readonly<{ messages: Messages; hasPicture: boolean; large?: boolean; avatar?: ReactNode }>) {
  const copy = messages.onboarding.picture;
  const viewOnly = useViewOnly();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [error, setError] = useState<AvatarError | null>(null);
  const busy = saving || refreshing;
  if (viewOnly) return null;

  async function save(prepare: () => Promise<Blob | null>) {
    setError(null);
    setSaving(true);
    try {
      const image = await prepare().catch(() => "invalidImage" as const);
      const problem = image === "invalidImage" ? image : await savePicture(image);
      setError(problem);
      // The page and the account menu show the new picture.
      if (!problem) startRefresh(() => router.refresh());
    } finally {
      setSaving(false);
    }
  }

  function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void save(() => compressImage(file, AVATAR_EDGE));
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !busy) void save(() => compressImage(file, AVATAR_EDGE));
  }

  if (large) {
    return (
      <div className="profile-picture-field is-large">
        <div
          className={`task-drop${hasPicture ? " has-picture" : ""}${dragging ? " is-dragging" : ""}${busy ? " is-disabled" : ""}`}
          aria-busy={busy || undefined}
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
        >
          <label htmlFor={inputId} className="task-drop-main">
            {hasPicture ? <>{avatar}<span className="sr-only" role="status">{busy ? copy.saving : copy.change}</span></> : (
              <>
                <span className="task-drop-camera"><CameraIcon size={28} /></span>
                <strong>{copy.upload}</strong>
                <span role="status">{busy ? copy.saving : copy.hint}</span>
              </>
            )}
          </label>
          <input ref={input} id={inputId} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" onChange={choose} disabled={busy} />
          {hasPicture ? (
            <div className="profile-picture-actions">
              <button className="btn sm secondary" type="button" onClick={() => input.current?.click()} disabled={busy} aria-busy={busy || undefined}>{busy ? copy.saving : copy.change}</button>
              <button className="btn sm secondary" type="button" onClick={() => void save(async () => null)} disabled={busy}>{copy.remove}</button>
            </div>
          ) : (
            <label htmlFor={inputId} className="task-drop-art" aria-hidden="true">
              <span className="task-drop-art-back" />
              <span className="task-drop-art-front"><span className="task-drop-head" /><span className="task-drop-shoulders" /></span>
              <span className="task-drop-plus"><PlusIcon size={22} /></span>
            </label>
          )}
        </div>
        {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
      </div>
    );
  }

  return (
    <div className="profile-picture-field">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={choose} />
      <button className="btn sm secondary" type="button" onClick={() => input.current?.click()} disabled={busy} aria-busy={busy || undefined}>{busy ? copy.saving : hasPicture ? copy.change : copy.upload}</button>
      {hasPicture ? <button className="btn sm secondary" type="button" onClick={() => void save(async () => null)} disabled={busy}>{copy.remove}</button> : null}
      {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
    </div>
  );
}
