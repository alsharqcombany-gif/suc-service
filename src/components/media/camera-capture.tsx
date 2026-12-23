"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { CameraIcon, CancelIcon } from "@/components/fleet/modal-icons";
import { encodeCompressedJpeg } from "./compress-image";

export type CameraProblem = "unsupported" | "denied" | "unavailable";

/** Whether this browser can show a camera preview (needs a secure page). Check it inside the click handler to fall back to a file input there. */
export function cameraSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
}

type Props = Readonly<{
  /** The camera is requested while true; the parent sets it back to false in `onClose`. */
  open: boolean;
  title: string;
  captureLabel: string;
  cancelLabel: string;
  /** The photo taken, already compressed (global image rule). */
  onCapture?: (photo: File) => void;
  /** Instead of `onCapture`: the frame as the camera gave it, for a photo that is checked on the device and never uploaded. */
  onRawCapture?: (frame: HTMLCanvasElement) => void;
  /** Called several times a second while the preview is shown, to guide the person. */
  onPreviewFrame?: (video: HTMLVideoElement) => void;
  /** Drawn over the preview. */
  overlay?: ReactNode;
  /** Shown between the preview and the buttons. */
  guidance?: ReactNode;
  captureDisabled?: boolean;
  /** Ask for a detailed picture (reading small print). */
  highResolution?: boolean;
  /** Called whenever the camera closes: capture, cancel, Escape, a problem, or the page hidden. */
  onClose: () => void;
  /** No camera API ("unsupported"), permission refused ("denied"), or any other failure. */
  onProblem: (problem: CameraProblem) => void;
  /** True while the camera is starting or shown (e.g. to pause another use of the camera). */
  onActiveChange?: (active: boolean) => void;
}>;

/**
 * Take a photo with the device camera in a preview dialog (shared by the
 * Supervisor field panel and Communications). The camera is on only while the
 * dialog is open: every track is stopped and detached on capture, cancel,
 * Escape, a hidden or closed page, and unmount, so the camera (and its
 * indicator) turns off.
 */
export function CameraCapture({ open, title, captureLabel, cancelLabel, onCapture, onRawCapture, onPreviewFrame, overlay, guidance, captureDisabled, highResolution, onClose, onProblem, onActiveChange }: Props) {
  const [showing, setShowing] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Bumped whenever the camera must close: a request still waiting for permission is then discarded. */
  const session = useRef(0);
  const callbacks = useRef({ onCapture, onRawCapture, onPreviewFrame, onClose, onProblem, onActiveChange });
  const openRef = useRef(open);
  useEffect(() => {
    callbacks.current = { onCapture, onRawCapture, onPreviewFrame, onClose, onProblem, onActiveChange };
    openRef.current = open;
  });

  function release() {
    session.current += 1;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  // Start when requested, stop when the parent closes it.
  useEffect(() => {
    if (!open) {
      release();
      return;
    }
    if (!cameraSupported()) {
      callbacks.current.onProblem("unsupported");
      callbacks.current.onClose();
      return;
    }
    const current = ++session.current;
    void navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, ...(highResolution ? { width: { ideal: 1920 }, height: { ideal: 1080 } } : {}) }, audio: false }).then(
      (stream) => {
        if (current !== session.current || document.visibilityState !== "visible") {
          // Closed, hidden, or unmounted while waiting for permission.
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        streamRef.current = stream;
        // The camera was taken away (another app, unplugged): close the preview.
        stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => {
          if (streamRef.current !== stream) return;
          release();
          setShowing(false);
          callbacks.current.onClose();
        }));
        setShowing(true);
      },
      (error: unknown) => {
        if (current !== session.current) return;
        callbacks.current.onProblem(error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "unavailable");
        callbacks.current.onClose();
      },
    );
  }, [open, highResolution]);

  useEffect(() => { callbacks.current.onActiveChange?.(open); }, [open]);
  useEffect(() => () => callbacks.current.onActiveChange?.(false), []);

  // Shown only while requested and the stream is ready (a parent closing it hides it at once).
  const visible = open && showing;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (visible) {
      if (!dialog.open) dialog.showModal();
      if (videoRef.current && streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (video?.videoWidth) callbacks.current.onPreviewFrame?.(video);
    }, 300);
    return () => window.clearInterval(timer);
  }, [visible]);

  // Never leave the camera on in the background or after leaving the page.
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === "hidden" && openRef.current) {
        release();
        setShowing(false);
        callbacks.current.onClose();
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", release);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", release);
      release();
    };
  }, []);

  async function capture() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    if (callbacks.current.onRawCapture) {
      const frame = document.createElement("canvas");
      frame.width = video.videoWidth;
      frame.height = video.videoHeight;
      const context = frame.getContext("2d");
      context?.drawImage(video, 0, 0);
      release();
      setShowing(false);
      callbacks.current.onClose();
      if (context) callbacks.current.onRawCapture(frame);
      else callbacks.current.onProblem("unavailable");
      return;
    }
    // The frame is drawn synchronously; the camera is off before encoding finishes.
    const encoding = encodeCompressedJpeg(video, video.videoWidth, video.videoHeight);
    release();
    setShowing(false);
    callbacks.current.onClose();
    try {
      const blob = await encoding;
      callbacks.current.onCapture?.(new File([blob], "photo.jpg", { type: "image/jpeg" }));
    } catch {
      callbacks.current.onProblem("unavailable");
    }
  }

  function cancel() {
    release();
    setShowing(false);
    callbacks.current.onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal-card fleet-modal field-camera-dialog"
      aria-labelledby="camera-capture-title"
      onCancel={(event) => { event.preventDefault(); cancel(); }}
      onClose={() => { if (streamRef.current) cancel(); }}
    >
      <ModalHeader titleId="camera-capture-title" title={title} icon={<CameraIcon />} />
      <div className="modal-body">
        {overlay ? (
          <div className="camera-framed"><video ref={videoRef} className="field-camera-video" playsInline muted aria-label={title} />{overlay}</div>
        ) : <video ref={videoRef} className="field-camera-video" playsInline muted aria-label={title} />}
        {guidance}
        <ModalActions>
          <button className="btn primary" type="button" disabled={captureDisabled} onClick={() => void capture()}><CameraIcon />{captureLabel}</button>
          <button className="btn secondary" type="button" onClick={cancel}><CancelIcon />{cancelLabel}</button>
        </ModalActions>
      </div>
    </dialog>
  );
}
