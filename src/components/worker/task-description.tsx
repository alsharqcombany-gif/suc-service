import { VoiceNote } from "@/components/media/voice-note";
import type { Messages } from "@/i18n/types";

/** A task's description or notes, read only: its text and/or recording; nothing when there is neither. */
export function TaskDescription({ label, text, voiceUrl, voiceGone, messages }: Readonly<{ label: string; text: string | null; voiceUrl: string | null; voiceGone?: boolean; messages: Messages }>) {
  if (!text && !voiceUrl && !voiceGone) return null;
  return (
    <div className="fleet-note-box">
      <b>{label}</b>
      {text ? <p><bdi>{text}</bdi></p> : null}
      <VoiceNote url={voiceUrl} gone={voiceGone} label={label} messages={messages} />
    </div>
  );
}
