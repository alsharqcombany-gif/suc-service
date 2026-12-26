"use client";

import { fill } from "@/components/fleet/format";
import { voiceClock, type useVoiceRecorder } from "@/components/media/use-voice-recorder";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { VoiceProblem } from "@/components/media/voice-problem";
import type { Messages } from "@/i18n/types";

/**
 * A reason as one box, WhatsApp style (fault report, hold): the text with a microphone at its inline end. Unlike the
 * task's `DescriptionComposer`, the written reason is required and the recording is added to it, so the text stays
 * in place while the recording (in progress, or ready to play) takes a line of its own inside the same box.
 */
export function ReasonComposer({ messages, labelId, name, minLength, maxLength, placeholder, recorder, disabled, invalid }: Readonly<{
  messages: Messages;
  labelId: string;
  name: string;
  minLength: number;
  maxLength: number;
  placeholder: string;
  recorder: ReturnType<typeof useVoiceRecorder>;
  disabled: boolean;
  invalid: boolean;
}>) {
  const voice = messages.monitor.work.voice;
  const { state, problem, seconds, url, start, stop, remove } = recorder;
  const recordLabel = `${voice.record} (${messages.faults.report.optional})`;
  return (
    <div className="composer-wrap">
      <div className={`composer has-note is-${state}`}>
        <div className="composer-line">
          <textarea className="composer-input" name={name} rows={3} required minLength={minLength} maxLength={maxLength} placeholder={placeholder}
            aria-labelledby={labelId} aria-invalid={invalid || undefined} />
          {state === "idle" ? (
            <>
              <span className="composer-divider" aria-hidden="true" />
              <button type="button" className="composer-icon" onClick={() => void start()} disabled={disabled} aria-label={recordLabel} title={recordLabel}><MicIcon /></button>
            </>
          ) : null}
        </div>
        {state === "recording" ? (
          <div className="composer-line composer-note">
            <button type="button" className="composer-icon is-quiet" onClick={remove} aria-label={voice.delete} title={voice.delete}><TrashIcon /></button>
            <span className="composer-recording" role="status"><span className="composer-dot" aria-hidden="true" />{fill(voice.recording, { time: voiceClock(seconds) })}</span>
            <button type="button" className="composer-icon is-recording" onClick={stop} aria-label={voice.stop} title={voice.stop}><StopIcon /></button>
          </div>
        ) : state === "done" ? (
          <div className="composer-line composer-note">
            {url ? <audio className="composer-audio" controls src={url} aria-label={fill(voice.recorded, { time: voiceClock(seconds) })} /> : null}
            <button type="button" className="composer-icon is-quiet" onClick={remove} disabled={disabled} aria-label={voice.delete} title={voice.delete}><TrashIcon /></button>
          </div>
        ) : null}
      </div>
      {problem ? <VoiceProblem messages={messages} problem={problem} unsupported={voice.unsupported} className="field-hint tone-warning-text" /> : null}
    </div>
  );
}
