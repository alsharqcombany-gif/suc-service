"use client";

import { useState } from "react";
import { TITLE_MAX, VOICE_MAX_SECONDS } from "@/features/work/model";
import { fill } from "@/components/fleet/format";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { useVoiceRecorder, voiceClock as clock } from "@/components/media/use-voice-recorder";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  messages: Messages;
  labelId: string;
  disabled?: boolean;
  onVoiceChange: (recording: Blob | null) => void;
}>;

/**
 * "Work performed", WhatsApp style: a text box with a microphone icon at its
 * inline end (far left in Arabic). Tap the mic to record (stops by itself at
 * VOICE_MAX_SECONDS), ■ to stop, then play it back or delete it with 🗑 to
 * type instead. While a recording exists the text is not sent. The box keeps
 * one height in every state so the fields below never move, and the
 * microphone is released as soon as recording stops or the form closes.
 */
export function DescriptionComposer({ messages, labelId, disabled, onVoiceChange }: Props) {
  const copy = messages.monitor.work;
  const [text, setText] = useState("");
  const { state, problem, seconds, url, start, stop, remove } = useVoiceRecorder({ maxSeconds: VOICE_MAX_SECONDS, onChange: onVoiceChange });

  return (
    <div className="composer-wrap">
      <div className={`composer is-${state}`}>
        {state === "idle" ? (
          <>
            <textarea
              className="composer-input"
              name="title"
              rows={2}
              required
              minLength={2}
              maxLength={TITLE_MAX}
              value={text}
              onChange={(event) => setText(event.currentTarget.value)}
              placeholder={copy.descriptionPlaceholder}
              aria-labelledby={labelId}
              disabled={disabled}
            />
            {text.trim() === "" ? (
              <>
                <span className="composer-divider" aria-hidden="true" />
                <button type="button" className="composer-icon" onClick={start} disabled={disabled} aria-label={copy.voice.record} title={copy.voice.record}><MicIcon /></button>
              </>
            ) : null}
          </>
        ) : state === "recording" ? (
          <>
            <button type="button" className="composer-icon is-quiet" onClick={remove} aria-label={copy.voice.delete} title={copy.voice.delete}><TrashIcon /></button>
            <span className="composer-recording" role="status"><span className="composer-dot" aria-hidden="true" />{fill(copy.voice.recording, { time: clock(seconds) })}</span>
            <button type="button" className="composer-icon is-recording" onClick={stop} aria-label={copy.voice.stop} title={copy.voice.stop}><StopIcon /></button>
          </>
        ) : (
          <>
            {url ? <audio className="composer-audio" controls src={url} aria-label={fill(copy.voice.recorded, { time: clock(seconds) })} /> : null}
            <button type="button" className="composer-icon is-quiet" onClick={remove} disabled={disabled} aria-label={copy.voice.delete} title={copy.voice.delete}><TrashIcon /></button>
          </>
        )}
      </div>
      {problem ? <small className="field-hint tone-warning-text" role="status">{copy.voice[problem]}</small> : null}
    </div>
  );
}
