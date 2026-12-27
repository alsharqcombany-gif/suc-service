"use client";

import { useEffect, useRef, useState } from "react";
import { TITLE_MAX, VOICE_MAX_SECONDS } from "@/features/work/model";
import { fill } from "@/components/fleet/format";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { VoiceProblem } from "@/components/media/voice-problem";
import { useVoiceRecorder, voiceClock as clock } from "@/components/media/use-voice-recorder";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  messages: Messages;
  labelId: string;
  disabled?: boolean;
  onVoiceChange: (recording: Blob | null) => void;
  /** Field name, "title" (the description) unless given. */
  name?: string;
  required?: boolean;
  maxLength?: number;
  placeholder?: string;
  initialText?: string;
  /** A recording already saved, played (and deleted) here until another one is made. */
  savedUrl?: string | null;
  onTextChange?: () => void;
  onTextBlur?: () => void;
  onRecordingChange?: (recording: boolean) => void;
  /** The recording of an unfinished form, given back once. */
  restored?: Readonly<{ voice: Blob | null }> | null;
}>;

/**
 * A task's description or notes, WhatsApp style: a text box with a microphone icon at its
 * inline end (far left in Arabic). Tap the mic to record (stops by itself at
 * VOICE_MAX_SECONDS), ■ to stop, then play it back or delete it with 🗑 to
 * type instead. While a recording exists the text is not sent. The box keeps
 * one height in every state so the fields below never move, and the
 * microphone is released as soon as recording stops or the form closes.
 */
export function DescriptionComposer({ messages, labelId, disabled, onVoiceChange, name = "title", required = true, maxLength = TITLE_MAX, placeholder, initialText = "", savedUrl = null, onTextChange, onTextBlur, onRecordingChange, restored = null }: Props) {
  const copy = messages.monitor.work;
  const [text, setText] = useState(initialText);
  const { state, problem, seconds, url, start, stop, remove, load } = useVoiceRecorder({ maxSeconds: VOICE_MAX_SECONDS, onChange: onVoiceChange });
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  useEffect(() => { if (restored) loadRef.current(restored.voice); }, [restored]);
  const recording = state === "recording";
  useEffect(() => { onRecordingChange?.(recording); }, [recording, onRecordingChange]);
  const playUrl = url ?? savedUrl;

  return (
    <div className="composer-wrap">
      <div className={`composer is-${state === "idle" && savedUrl ? "done" : state}`}>
        {state === "idle" && !savedUrl ? (
          <>
            <textarea
              className="composer-input"
              name={name}
              rows={2}
              required={required}
              minLength={required ? 2 : undefined}
              maxLength={maxLength}
              value={text}
              onChange={(event) => { setText(event.currentTarget.value); onTextChange?.(); }}
              onBlur={onTextBlur}
              dir={text ? "auto" : undefined}
              placeholder={placeholder ?? copy.descriptionPlaceholder}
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
            {playUrl ? <audio className="composer-audio" controls src={playUrl} aria-label={url ? fill(copy.voice.recorded, { time: clock(seconds) }) : copy.voiceDescription} /> : null}
            <button type="button" className="composer-icon is-quiet" onClick={remove} disabled={disabled} aria-label={copy.voice.delete} title={copy.voice.delete}><TrashIcon /></button>
          </>
        )}
      </div>
      {problem ? <VoiceProblem messages={messages} problem={problem} unsupported={copy.voice.unsupported} className="field-hint tone-warning-text" /> : null}
    </div>
  );
}
