"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ChangeEvent } from "react";
import { useViewOnly } from "@/components/layout/view-only";
import { compressImage } from "@/components/media/compress-image";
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

/** "Upload" / "change" and "remove" for the signed-in person's own picture; saved as soon as it is chosen. */
export function ProfilePictureField({ messages, hasPicture }: Readonly<{ messages: Messages; hasPicture: boolean }>) {
  const copy = messages.onboarding.picture;
  const viewOnly = useViewOnly();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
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

  return (
    <div className="profile-picture-field">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={choose} />
      <button className="btn sm secondary" type="button" onClick={() => input.current?.click()} disabled={busy} aria-busy={busy || undefined}>{busy ? copy.saving : hasPicture ? copy.change : copy.upload}</button>
      {hasPicture ? <button className="btn sm secondary" type="button" onClick={() => void save(async () => null)} disabled={busy}>{copy.remove}</button> : null}
      {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
    </div>
  );
}
