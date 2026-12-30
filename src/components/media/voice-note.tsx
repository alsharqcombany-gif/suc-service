"use client";

import { useState } from "react";
import type { Messages } from "@/i18n/types";

const fileOf = (url: string) => url.split("?", 1)[0];

/**
 * A stored recording: its player, or a line saying the file was deleted after its 90 days (the record stays). Nothing when there was none.
 * The page signs a new address on each refresh; the one being played stays until its end, or the sound would start over.
 */
export function VoiceNote({ url, gone, label, messages }: Readonly<{ url: string | null; gone?: boolean; label: string; messages: Messages }>) {
  const [playing, setPlaying] = useState<string | null>(null);
  if (url) {
    const src = playing !== null && fileOf(playing) === fileOf(url) ? playing : url;
    return <audio className="work-voice" controls preload="none" src={src} aria-label={label} onPlay={() => setPlaying(src)} onEnded={() => setPlaying(null)} />;
  }
  return gone ? <small className="field-hint">{label}: {messages.communicationsPage.fileExpired}</small> : null;
}
