"use client";

import { cameraErrorState, type CameraState } from "./model";

/**
 * Opens the device camera with `getUserMedia` and checks that a live video
 * track was really obtained. Camera access needs a secure context (HTTPS or
 * localhost); on plain HTTP browsers hide `navigator.mediaDevices`.
 * The caller owns the returned stream and must stop its tracks.
 */
export async function acquireCamera(video: MediaTrackConstraints | true = true): Promise<{ stream: MediaStream; state: "granted" } | { stream: null; state: CameraState }> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return { stream: null, state: "unsupported" };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState !== "live") {
      stream.getTracks().forEach((t) => t.stop());
      return { stream: null, state: "in_use" };
    }
    return { stream, state: "granted" };
  } catch (error) {
    return { stream: null, state: cameraErrorState(error) };
  }
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}
