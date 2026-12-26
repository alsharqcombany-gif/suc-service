"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { acquireCamera, stopStream } from "@/features/live-camera/camera";
import { BEST_QUALITY, countPresence, isSendingPage, LIVE_CAMERA, liveCameraTopic, nextFrameDue, nextFrameQuality } from "@/features/live-camera/model";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Messages } from "@/i18n/types";

/**
 * Shares the supervisor's camera with Admin as near-live frames while a trip
 * is active and the page is visible (user decision, 2026-12-06). The camera
 * stays on for the whole trip with a visible banner and preview; a frame is
 * sent only while at least one Admin viewer is on the channel. Frames go over
 * a private Realtime channel and are never stored. The server-side Realtime
 * policies decide who may send and watch; this component only follows them.
 *
 * One frame a second (user request 2026-12-24), whatever the distance to the
 * server (2026-12-26): the next frame does not wait for the confirmation of
 * the one before, up to `maxUnconfirmed` on their way. A slow network lowers
 * the size and quality, so frames never pile up. A frame lives in memory only
 * until it is sent.
 */

/** `allowed`: the browser's camera permission right now, as the page already knows it. */
type Props = Readonly<{ userId: string; active: boolean; allowed: boolean; messages: Messages }>;
type Problem = "denied" | "unavailable" | "in_use" | "unsupported" | "connection" | null;
const RETRY_MS = 5_000;

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Encodes the current video frame as a JPEG data URL within the size budget, from the given level down. */
async function encodeFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement, from: number): Promise<string | null> {
  if (!video.videoWidth || !video.videoHeight) return null;
  const context = canvas.getContext("2d");
  if (!context) return null;
  for (const { edgePx, quality } of LIVE_CAMERA.levels.slice(from)) {
    const scale = Math.min(1, edgePx / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    // Setting a canvas's size clears and reallocates it: only when it changes.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob || blob.type !== "image/jpeg") return null;
    // Base64 is 4 characters for every 3 bytes, after the "data:image/jpeg;base64," prefix.
    if (Math.ceil(blob.size / 3) * 4 + 23 <= LIVE_CAMERA.maxFrameChars) return toDataUrl(blob);
  }
  return null;
}

export function LiveCameraPublisher({ userId, active, allowed, messages }: Props) {
  const copy = messages.liveCamera;
  const [visible, setVisible] = useState(true);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [viewers, setViewers] = useState(0);
  const [problem, setProblem] = useState<Problem>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  const running = active && visible;

  // Camera: on only while running; every track is stopped otherwise. A camera
  // that is missing or held by another app is retried every few seconds.
  const [attempt, setAttempt] = useState(0);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [canSwitch, setCanSwitch] = useState(false);
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let own: MediaStream | null = null;
    let retry: number | undefined;
    void acquireCamera({ facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 } }).then((result) => {
      if (cancelled) {
        stopStream(result.stream);
        return;
      }
      if (!result.stream) {
        setProblem(result.state === "denied" || result.state === "in_use" || result.state === "unsupported" ? result.state : "unavailable");
        if (result.state === "in_use" || result.state === "unavailable") retry = window.setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
        return;
      }
      own = result.stream;
      result.stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => {
        if (cancelled) return;
        setStream(null);
        setProblem("in_use");
        retry = window.setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }));
      setProblem(null);
      setStream(result.stream);
      // Known only once the camera is allowed: a device with one camera gets no switch.
      void navigator.mediaDevices.enumerateDevices().then((devices) => {
        if (!cancelled) setCanSwitch(devices.filter((device) => device.kind === "videoinput").length > 1);
      }).catch(() => undefined);
    });
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      stopStream(own);
      setStream(null);
    };
  }, [running, attempt, facing]);

  // A refused camera is not retried by itself (nothing would change), but it returns as soon as the
  // person allows it again: it used to stay off for the rest of the trip (QA 2026-12-24).
  const refused = problem === "denied";
  useEffect(() => {
    if (!running || !refused || !allowed) return;
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) setAttempt((n) => n + 1); });
    return () => { cancelled = true; };
  }, [running, refused, allowed]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
  }, [stream]);

  // Channel: joined while the camera is on; frames are sent only while someone watches.
  useEffect(() => {
    if (!stream) return;
    const supabase = createSupabaseBrowserClient();
    const canvas = document.createElement("canvas");
    let channel: RealtimeChannel | null = null;
    let watching = 0;
    /** Another page with this trip open may be the one that sends. */
    let sender = true;
    const key = `publisher-${crypto.randomUUID()}`;
    const since = Date.now();
    let cancelled = false;
    let joined = false;

    void (async () => {
      await supabase.realtime.setAuth().catch(() => undefined);
      if (cancelled) return;
      channel = supabase.channel(liveCameraTopic(userId), { config: { private: true, broadcast: { ack: true }, presence: { key } } });
      channel
        .on("presence", { event: "sync" }, () => {
          watching = channel ? countPresence(channel.presenceState(), "viewer") : 0;
          sender = !channel || isSendingPage(channel.presenceState(), key, since);
          setViewers(watching);
        })
        .subscribe((status) => {
          joined = status === "SUBSCRIBED";
          if (cancelled) return;
          if (status === "SUBSCRIBED") {
            setProblem(null);
            void channel?.track({ role: "publisher", since });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setProblem("connection");
          }
        });
    })();

    let unconfirmed = 0;
    /** A beat came while too many frames were on their way. */
    let waiting = false;
    let quality = BEST_QUALITY;
    async function sendFrame() {
      const video = videoRef.current;
      // Only on the open channel: `send` on a closed one falls back to an HTTP request per frame.
      // Muted: the phone paused the camera (a call, another app), and the picture is an old one.
      if (!channel || !joined || watching === 0 || !sender || !video || stream?.getVideoTracks()[0]?.muted) return;
      unconfirmed += 1;
      try {
        const at = Date.now();
        const image = await encodeFrame(video, canvas, quality.index);
        if (!image || cancelled || !joined) return;
        const startedAt = performance.now();
        const result = await channel.send({ type: "broadcast", event: LIVE_CAMERA.event, payload: { image, at } }, { timeout: LIVE_CAMERA.sendTimeoutMs });
        quality = nextFrameQuality(quality, { ok: result === "ok", tookMs: performance.now() - startedAt });
      } catch {
        // A lost frame is replaced by the next one.
        quality = nextFrameQuality(quality, { ok: false, tookMs: 0 });
      } finally {
        unconfirmed -= 1;
        // The beat was waiting for this confirmation: go on at once.
        if (waiting && !cancelled) beat();
      }
    }
    // One timer, set again by each beat: never two at once.
    let due = performance.now() + LIVE_CAMERA.frameIntervalMs;
    let timer = window.setTimeout(beat, LIVE_CAMERA.frameIntervalMs);
    function beat() {
      waiting = unconfirmed >= LIVE_CAMERA.maxUnconfirmed;
      if (waiting) return;
      const now = performance.now();
      due = nextFrameDue(due, now);
      timer = window.setTimeout(beat, due - now);
      void sendFrame();
    }

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      setViewers(0);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [stream, userId]);

  if (!active) return null;

  const notice = problem === "denied" ? copy.cameraDenied
    : problem === "in_use" ? copy.cameraInUse
      : problem === "unsupported" ? copy.cameraUnsupported
        : problem === "unavailable" ? copy.cameraUnavailable
          : problem === "connection" ? copy.connectionError
            : null;

  return (
    <aside className="live-camera-sharing" aria-labelledby="live-camera-sharing-title">
      <video ref={videoRef} className="live-camera-sharing-preview" playsInline muted aria-label={copy.previewLabel} hidden={!stream} />
      <div className="live-camera-sharing-copy">
        <strong id="live-camera-sharing-title">
          <span className={`status ${stream ? (viewers > 0 ? "tone-danger" : "tone-success") : "tone-warning"}`}>
            {stream ? (viewers > 0 ? copy.watching : copy.notWatching) : copy.statuses.offline}
          </span>
          {copy.sharingTitle}
        </strong>
        <span>{copy.sharingDescription}</span>
        {notice ? <span className="live-camera-sharing-problem" role="alert">{notice}</span> : null}
        {canSwitch && stream ? <button className="btn secondary sm" type="button" onClick={() => setFacing((now) => (now === "user" ? "environment" : "user"))}>{copy.switchCamera}</button> : null}
      </div>
    </aside>
  );
}
