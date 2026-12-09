"use client";

import { useEffect, useRef, useState } from "react";
import { VOICE_MAX_SECONDS, TITLE_MAX } from "@/features/work/model";
import { fill } from "@/components/fleet/format";
import type { Messages } from "@/i18n/types";

/** Containers the server accepts, in order of preference (Chrome/Firefox: WebM/Ogg Opus; Safari: MP4/AAC). */
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const MicIcon = () => (
  <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>
);
const TrashIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
    <path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Zm4 2v8h2v-8h-2Zm4 0v8h2v-8h-2Z" />
  </svg>
);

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
  const [state, setState] = useState<"idle" | "recording" | "done">("idle");
  const [problem, setProblem] = useState<"unsupported" | "denied" | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const discard = useRef(false);

  function release() {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
  }

  useEffect(() => () => {
    discard.current = true;
    if (recorder.current?.state === "recording") recorder.current.stop();
    release();
  }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function start() {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return setProblem("unsupported");
    const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    if (!mimeType) return setProblem("unsupported");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return setProblem("denied");
    }
    setProblem(null);
    discard.current = false;
    const chunks: Blob[] = [];
    const media = new MediaRecorder(stream.current, { mimeType });
    recorder.current = media;
    media.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };
    media.onstop = () => {
      release();
      if (discard.current) return;
      const blob = new Blob(chunks, { type: mimeType.split(";")[0] });
      setUrl(URL.createObjectURL(blob));
      setState("done");
      onVoiceChange(blob);
    };
    setSeconds(0);
    const startedAt = Date.now();
    timer.current = setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      setSeconds(elapsed);
      if (elapsed >= VOICE_MAX_SECONDS && media.state === "recording") media.stop();
    }, 250);
    media.start(1000);
    setState("recording");
  }

  function stop() {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }

  /** Deletes the recording (or abandons one in progress) and goes back to typing. */
  function remove() {
    if (recorder.current?.state === "recording") {
      discard.current = true;
      recorder.current.stop();
    }
    setUrl(null);
    setSeconds(0);
    setState("idle");
    onVoiceChange(null);
  }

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
