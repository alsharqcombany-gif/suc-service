import type { Messages } from "@/i18n/types";

/** A stored recording: its player, or a line saying the file was deleted after its 90 days (the record stays). Nothing when there was none. */
export function VoiceNote({ url, gone, label, messages }: Readonly<{ url: string | null; gone?: boolean; label: string; messages: Messages }>) {
  if (url) return <audio className="work-voice" controls preload="none" src={url} aria-label={label} />;
  return gone ? <small className="field-hint">{label}: {messages.communicationsPage.fileExpired}</small> : null;
}
