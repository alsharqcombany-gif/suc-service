"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { acquireCamera, stopStream } from "@/features/live-camera/camera";
import { countPresence, LIVE_CAMERA, liveCameraTopic } from "@/features/live-camera/model";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Messages } from "@/i18n/types";

/**
 * Shares the supervisor's camera with Admin as near-live frames while a trip
 * is active and the page is visible (user decision, 2026-12-06). The camera
 * stays on for the whole trip with a visible banner and preview; a frame is
 * sent only while at least one Admin viewer is on the channel. Frames go over
 * a private Realtime channel and are never stored. The server-side Realtime
 * policies decide who may send and watch; this component only follows them.
 */

type Props = Readonly<{ userId: string; active: boolean; messages: Messages }>;
type Problem = "denied" | "unavailable" | "in_use" | "unsupported" | "connection" | null;
const RETRY_MS = 5_000;

/** Encodes the current video frame as a JPEG data URL within the size budget. */
function encodeFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, LIVE_CAMERA.maxEdgePx / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of LIVE_CAMERA.qualities) {
    const image = canvas.toDataURL("image/jpeg", quality);
    if (image.startsWith("data:image/jpeg;base64,") && image.length <= LIVE_CAMERA.maxFrameChars) return image;
  }
  return null;
}

export function LiveCameraPublisher({ userId, active, messages }: Props) {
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
  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let own: MediaStream | null = null;
    let retry: number | undefined;
    void acquireCamera({ facingMode: { ideal: "environment" }, width: { ideal: 640 }, height: { ideal: 480 } }).then((result) => {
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
    });
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      stopStream(own);
      setStream(null);
    };
  }, [running, attempt]);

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
    let cancelled = false;

    void (async () => {
      await supabase.realtime.setAuth().catch(() => undefined);
      if (cancelled) return;
      channel = supabase.channel(liveCameraTopic(userId), { config: { private: true, presence: { key: `publisher-${crypto.randomUUID()}` } } });
      channel
        .on("presence", { event: "sync" }, () => {
          watching = channel ? countPresence(channel.presenceState(), "viewer") : 0;
          setViewers(watching);
        })
        .subscribe((status) => {
          if (cancelled) return;
          if (status === "SUBSCRIBED") {
            setProblem(null);
            void channel?.track({ role: "publisher" });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setProblem("connection");
          }
        });
    })();

    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!channel || watching === 0 || !video) return;
      const image = encodeFrame(video, canvas);
      if (image) void channel.send({ type: "broadcast", event: LIVE_CAMERA.event, payload: { image, at: Date.now() } });
    }, LIVE_CAMERA.frameIntervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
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
      </div>
    </aside>
  );
}
