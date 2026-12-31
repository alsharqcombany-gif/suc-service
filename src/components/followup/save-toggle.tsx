"use client";

import { nowOrLater } from "@/features/offline/client/later";
import { useState, useTransition } from "react";
import { toggleSavedItem } from "@/features/saved/actions";
import { isOnline } from "@/features/offline/client/connection";
import type { SavedKind } from "@/features/saved/model";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  kind: SavedKind;
  id: string;
  initial: boolean;
  messages: Messages;
  /** Icon-only button for table rows. */
  compact?: boolean;
  /** Called after the server confirms the change. */
  onChange?: (saved: boolean) => void;
  onError?: (message: string) => void;
}>;

/** Bookmark toggle (Follow-up Saved). Optimistic; reverts when the server refuses. */
export function SaveToggle({ kind, id, initial, messages, compact = false, onChange, onError }: Props) {
  const copy = messages.monitor.save;
  const [saved, setSaved] = useState(initial);
  const [pending, startTransition] = useTransition();
  const label = kind === "vehicle" ? (saved ? copy.savedVehicle : copy.saveVehicle) : (saved ? copy.savedCard : copy.saveCard);

  function toggle() {
    const next = !saved;
    setSaved(next);
    startTransition(async () => {
      const result = await nowOrLater({ action: "saved.toggle", args: [kind, id, next], entityId: id }, () => toggleSavedItem(kind, id, next)).catch(() => ({ ok: false as const }));
      if (result.ok) {
        onChange?.(next);
      } else {
        setSaved(!next);
        // Without a connection the page says so by itself.
        if (isOnline()) onError?.(copy.failed);
      }
    });
  }

  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v17l-6-4-6 4z" fill={saved ? "currentColor" : "none"} /></svg>
  );

  return (
    <button
      type="button"
      className={compact ? `icon-btn sm${saved ? " active" : ""}` : `btn${saved ? " primary" : ""}`}
      aria-pressed={saved}
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={(event) => { event.stopPropagation(); toggle(); }}
    >
      {icon}
      {compact ? null : <span>{saved ? copy.saved : copy.save}</span>}
    </button>
  );
}
