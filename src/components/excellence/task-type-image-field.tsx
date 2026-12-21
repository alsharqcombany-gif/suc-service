"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { FormSection } from "@/components/fleet/form-layout";
import { compressImage } from "@/components/media/compress-image";
import { TASK_TYPE_IMAGE_EDGE, type TaskTypeImageError } from "@/features/excellence/model";
import type { TaskType } from "@/features/work/model";
import type { Messages } from "@/i18n/types";
import { TaskTypeIcon } from "./task-type-icon";

/** What saving the form does to the image: undefined = keep it, null = remove it, a file = replace it. */
export type TaskTypeImageChange = Blob | null | undefined;

/** Uploads or removes a task type's image. */
export async function saveTaskTypeImage(type: TaskType, image: Blob | null): Promise<{ ok: true } | { ok: false; error: TaskTypeImageError }> {
  try {
    const body = new FormData();
    if (image) body.set("image", image, "icon.jpg");
    const response = await fetch(`/api/task-types/${encodeURIComponent(type)}/image`, { method: image ? "POST" : "DELETE", body: image ? body : undefined, credentials: "same-origin" });
    if (response.ok) return { ok: true };
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    const known = (["invalidImage", "imageTooLarge", "notFound", "forbidden"] as const).find((item) => item === error);
    return { ok: false, error: known ?? (response.status === 401 || response.status === 403 ? "forbidden" : "failed") };
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** The task-type dialog's icon: a preview, "upload" / "change" and "remove". Nothing is uploaded until the form is saved. */
export function TaskTypeImageField({ messages, type, imageUrl, disabled, onChange }: Readonly<{
  messages: Messages;
  /** "" for a type being added. */
  type: TaskType;
  imageUrl: string | null;
  disabled?: boolean;
  onChange: (change: TaskTypeImageChange) => void;
}>) {
  const copy = messages.excellence.cards;
  const input = useRef<HTMLInputElement>(null);
  const localUrl = useRef<string | null>(null);
  const [shown, setShown] = useState(imageUrl);
  const [preparing, setPreparing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => () => { if (localUrl.current) URL.revokeObjectURL(localUrl.current); }, []);

  function show(url: string | null, local: boolean) {
    if (localUrl.current) URL.revokeObjectURL(localUrl.current);
    localUrl.current = local ? url : null;
    setShown(url);
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setInvalid(false);
    setPreparing(true);
    try {
      const image = await compressImage(file, TASK_TYPE_IMAGE_EDGE);
      show(URL.createObjectURL(image), true);
      onChange(image);
    } catch {
      setInvalid(true);
    } finally {
      setPreparing(false);
    }
  }

  function remove() {
    setInvalid(false);
    show(null, false);
    onChange(imageUrl ? null : undefined);
  }

  return (
    <FormSection title={copy.image} hint={copy.imageHint} id="task-type-image" disabled={disabled}>
      <div className="task-type-image-field">
        <span className="icon-tile lg record-tile-icon" aria-hidden="true"><TaskTypeIcon type={type} imageUrl={shown} /></span>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(event) => void choose(event)} />
        <button className="btn sm secondary" type="button" onClick={() => input.current?.click()} disabled={preparing} aria-busy={preparing || undefined}>{shown ? copy.imageChange : copy.imageUpload}</button>
        {shown ? <button className="btn sm secondary" type="button" onClick={remove} disabled={preparing}>{copy.imageRemove}</button> : null}
      </div>
      {invalid ? <p className="notice tone-danger" role="alert">{copy.errors.invalidImage}</p> : null}
    </FormSection>
  );
}
