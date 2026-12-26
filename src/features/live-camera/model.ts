/**
 * Near-live field camera: a Maintenance Supervisor on an active trip sends a
 * small JPEG frame over a private Supabase Realtime channel while an Admin
 * watches. Frames are relayed, never stored. Authorization is enforced by the
 * Realtime policies in `supabase/migrations/20261206290000_live_camera.sql`.
 */

export const LIVE_CAMERA = {
  /** Time between frames while someone is watching (user request 2026-12-24: one second, was three). */
  frameIntervalMs: 1_000,
  /**
   * Frames sent but not yet confirmed by the server. Waiting for each confirmation made the round trip part of
   * the interval: a phone 1.1 s away from the server sent a frame every 2 s. Two at once keep the second, and a
   * network that cannot carry them gets fewer, smaller frames instead of a growing queue of old ones.
   */
  maxUnconfirmed: 2,
  /** How long one frame may take to be confirmed before it counts as lost. */
  sendTimeoutMs: 5_000,
  /** Longest edge and JPEG quality to send at, best first, until a frame fits `maxFrameChars`. */
  levels: [{ edgePx: 480, quality: 0.6 }, { edgePx: 480, quality: 0.45 }, { edgePx: 480, quality: 0.3 }, { edgePx: 360, quality: 0.3 }, { edgePx: 240, quality: 0.35 }] as const,
  /** Base64 data-URL budget per frame, well under the Realtime payload limit. */
  maxFrameChars: 150_000,
  /** A frame confirmed slower than this lowers the level; this many in a row below it raise it again. */
  slowSendMs: 1_500,
  fastSendsToRecover: 10,
  /** The viewer shows the feed as stale after this long without a frame. */
  staleAfterMs: 6_000,
  event: "frame",
} as const;

export function liveCameraTopic(userId: string): string {
  return `live-camera:${userId}`;
}

export type LiveCameraRole = "publisher" | "viewer";
export type LiveFrame = Readonly<{ image: string; at: number }>;

/** Level the publisher sends at (`index` in `LIVE_CAMERA.levels`), and the fast sends in a row since it last changed. */
export type FrameQuality = Readonly<{ index: number; fast: number }>;
export const BEST_QUALITY: FrameQuality = { index: 0, fast: 0 };

/** The quality of the next frame after one was sent: lower when the network was slow or lost it, better after a run of fast sends. */
export function nextFrameQuality(current: FrameQuality, sent: Readonly<{ ok: boolean; tookMs: number }>): FrameQuality {
  if (!sent.ok || sent.tookMs > LIVE_CAMERA.slowSendMs) return { index: Math.min(current.index + 1, LIVE_CAMERA.levels.length - 1), fast: 0 };
  if (current.index === 0) return BEST_QUALITY;
  return current.fast + 1 >= LIVE_CAMERA.fastSendsToRecover ? { index: current.index - 1, fast: 0 } : { index: current.index, fast: current.fast + 1 };
}

/**
 * When the next frame is due after the one that was due at `due` and is taken `now`. On time, the beat is kept, so
 * small timer delays never add up; late (a slow network, a paused page), it restarts from now without a burst.
 */
export function nextFrameDue(due: number, now: number): number {
  return (now - due < LIVE_CAMERA.frameIntervalMs / 4 ? due : now) + LIVE_CAMERA.frameIntervalMs;
}

/** Counts presences by role in a Realtime presence state (`channel.presenceState()`). */
export function countPresence(state: Readonly<Record<string, readonly unknown[]>>, role: LiveCameraRole): number {
  let count = 0;
  for (const entries of Object.values(state)) {
    for (const entry of entries) {
      if (entry && typeof entry === "object" && (entry as { role?: unknown }).role === role) count += 1;
    }
  }
  return count;
}

/**
 * Whether this page is the one that sends (user report 2026-12-26). With the trip open in two windows, or on a phone
 * and a computer, both sent, and the viewer flipped between two cameras. The page whose camera opened last sends;
 * when it closes or is hidden it leaves the channel and the other goes on.
 */
export function isSendingPage(state: Readonly<Record<string, readonly unknown[]>>, ownKey: string, ownSince: number): boolean {
  for (const [key, entries] of Object.entries(state)) {
    if (key === ownKey) continue;
    for (const entry of entries) {
      const { role, since } = (entry ?? {}) as { role?: unknown; since?: unknown };
      if (role !== "publisher" || typeof since !== "number") continue;
      if (since > ownSince || (since === ownSince && key > ownKey)) return false;
    }
  }
  return true;
}

/** Accepts only a JPEG data URL within the size budget and a sane timestamp. */
export function parseLiveFrame(payload: unknown): LiveFrame | null {
  if (!payload || typeof payload !== "object") return null;
  const { image, at } = payload as { image?: unknown; at?: unknown };
  if (typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,") || image.length > LIVE_CAMERA.maxFrameChars) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { image, at };
}

export type FeedStatus = "connecting" | "live" | "stale" | "waiting" | "offline" | "error";

/**
 * What the Admin viewer shows.
 * `waiting`: the device is on the channel but no frame arrived yet.
 * `offline`: the device is not on the channel (no active trip, page closed or hidden).
 */
export function feedStatus(input: Readonly<{ subscribed: boolean; failed: boolean; publishers: number; lastFrameAt: number | null; now: number }>): FeedStatus {
  // lastFrameAt is when this browser received the frame, so device clock skew does not matter.
  if (input.failed) return "error";
  if (!input.subscribed) return "connecting";
  if (input.publishers === 0) return "offline";
  if (input.lastFrameAt === null) return "waiting";
  return input.now - input.lastFrameAt > LIVE_CAMERA.staleAfterMs ? "stale" : "live";
}

/** Camera state on the supervisor's device, kept apart from Location. */
export type CameraState = "unknown" | "prompt" | "granted" | "denied" | "unavailable" | "in_use" | "unsupported";

/** Maps a getUserMedia failure (DOMException name) to a camera state. */
export function cameraErrorState(error: unknown): CameraState {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "unavailable";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "in_use";
    case "SecurityError":
    case "TypeError":
      return "unsupported";
    default:
      return "unavailable";
  }
}
