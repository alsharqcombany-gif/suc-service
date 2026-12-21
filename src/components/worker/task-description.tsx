/** A task's description or notes, read only: its text and/or recording; nothing when there is neither. */
export function TaskDescription({ label, text, voiceUrl }: Readonly<{ label: string; text: string | null; voiceUrl: string | null }>) {
  if (!text && !voiceUrl) return null;
  return (
    <div className="fleet-note-box">
      <b>{label}</b>
      {text ? <p><bdi>{text}</bdi></p> : null}
      {voiceUrl ? <audio className="work-voice" controls preload="none" src={voiceUrl} aria-label={label} /> : null}
    </div>
  );
}
