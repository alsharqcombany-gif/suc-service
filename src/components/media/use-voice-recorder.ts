"use client";

import { useEffect, useRef, useState } from "react";
import { refusalFor } from "@/features/device-access/browser";
import type { Refusal } from "@/features/device-access/model";

/** Containers the server accepts, in order of preference (Chrome/Firefox: WebM/Ogg Opus; Safari: MP4/AAC). */
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

export type VoiceRecorderState = "idle" | "recording" | "done";
export type VoiceRecorderProblem = Refusal | "unsupported" | "unavailable";

/** "m:ss" for a recording length. */
export function voiceClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Microphone recording shared by the worker task form and Communications.
 * Stops by itself at `maxSeconds`; `remove` deletes the recording (or abandons
 * one in progress). The microphone is released as soon as recording stops or
 * the component unmounts, and the playback URL is revoked when replaced.
 */
export function useVoiceRecorder({ maxSeconds, onChange }: Readonly<{ maxSeconds: number; onChange: (recording: Blob | null) => void }>) {
  const [state, setState] = useState<VoiceRecorderState>("idle");
  const [problem, setProblem] = useState<VoiceRecorderProblem | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const discard = useRef(false);
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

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
    } catch (error) {
      const refused = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      return setProblem(refused ? await refusalFor("microphone") : "unavailable");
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
      onChangeRef.current(blob);
    };
    setSeconds(0);
    const startedAt = Date.now();
    timer.current = setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      setSeconds(elapsed);
      if (elapsed >= maxSeconds && media.state === "recording") media.stop();
    }, 250);
    media.start(1000);
    setState("recording");
  }

  function stop() {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }

  /** Deletes the recording (or abandons one in progress) and goes back to idle. */
  function remove() {
    if (recorder.current?.state === "recording") {
      discard.current = true;
      recorder.current.stop();
    }
    setUrl(null);
    setSeconds(0);
    setState("idle");
    onChangeRef.current(null);
  }

  /** A recording kept from before (an unfinished form); null: none. */
  function load(blob: Blob | null) {
    if (!blob) return remove();
    setUrl(URL.createObjectURL(blob));
    setState("done");
    onChangeRef.current(blob);
  }

  return { state, problem, seconds, url, start, stop, remove, load };
}
