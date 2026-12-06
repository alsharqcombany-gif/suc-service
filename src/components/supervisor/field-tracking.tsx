"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { distanceM, isInServiceRegion } from "@/features/tracking/geo";
import { signalEvidence, type DeviceHealth, type DeviceStatus, type LocationError } from "@/features/tracking/engine";
import type { Messages } from "@/i18n/types";

/**
 * Maintenance Supervisor field access: explains and requests Location and
 * Camera permission once, then tracks the device continuously with
 * `watchPosition` while a Supervisor page is open, batching points to
 * /api/tracking/report where the server runs detection (stops, geofences,
 * route deviation, signal loss). Web pages cannot track in the background;
 * when the page is hidden or closed the server is told tracking is paused.
 *
 * GPS signal: browsers send no position while the device stands still, so a
 * quiet watch is not a lost signal. The last valid fix and the last movement
 * are tracked separately; when no fix arrived for a report interval the watch
 * is restarted to ask for a fresh fix (the heartbeat probe), and only
 * repeated failed attempts (errors or inaccurate fixes) over time count as a
 * lost signal. Every upload carries a heartbeat (fix age, accuracy, failures)
 * so the server can tell a still device, a lost GPS signal, and a lost
 * connection apart.
 */

type LocalStatus = DeviceStatus | "prompt" | "starting";
/** What the status pill shows: the tracking status, or a still device / lost connection while tracking. */
type DisplayStatus = LocalStatus | "stationary" | "connection_lost";
export type Fix = Readonly<{ lat: number; lng: number; accuracyM: number | null; at: number }>;

type FieldAccess = Readonly<{
  status: LocalStatus;
  fix: Fix | null;
  camera: PermissionState | "unknown";
  requestAccess: () => void;
  setTripActive: (active: boolean) => void;
}>;

const FieldAccessContext = createContext<FieldAccess | null>(null);

export function useFieldAccess(): FieldAccess | null {
  return useContext(FieldAccessContext);
}

type QueuedPoint = { lat: number; lng: number; accuracyM: number | null; speedMps: number | null; headingDeg: number | null; recordedAt: number };

const DISMISS_KEY = "suc-field-access-dismissed";
const ACCEPTED_KEY = "suc-field-access-accepted";
const CAMERA_ASKED_KEY = "suc-field-camera-asked";
const QUEUE_MAX = 600;

async function queryPermission(name: "geolocation" | "camera"): Promise<PermissionStatus | null> {
  try {
    return await navigator.permissions.query({ name: name as PermissionName });
  } catch {
    return null;
  }
}

function round(value: number | null, digits: number): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function FieldAccessProvider({ messages, userId, children }: Readonly<{ messages: Messages; userId: string; children: ReactNode }>) {
  const copy = messages.fieldAccess;
  const [status, setStatus] = useState<LocalStatus>("starting");
  const [fix, setFix] = useState<Fix | null>(null);
  const [camera, setCamera] = useState<PermissionState | "unknown">("unknown");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [tripActive, setTripActive] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const queueKey = `suc-tracking-queue:${userId}`;
  const queue = useRef<QueuedPoint[]>([]);
  const pendingStatus = useRef<DeviceStatus | null>(null);
  const reportedStatus = useRef<DeviceStatus | null>(null);
  const lastSent = useRef<QueuedPoint | null>(null);
  /** Last valid fix (device clock), independent of whether the coordinates changed. */
  const lastFixAt = useRef<number | null>(null);
  const lastFixAccuracy = useRef<number | null>(null);
  /** Failed fix attempts since the last valid fix, and the latest failure. */
  const failedAttempts = useRef(0);
  const lastError = useRef<LocationError | null>(null);
  /** Where the device last moved to (beyond the stop radius), and when. */
  const moveAnchor = useRef<{ lat: number; lng: number; at: number } | null>(null);
  const probing = useRef(false);
  /** Since when the device waits for its first valid fix (lastFixAt is null until then). */
  const watchingSince = useRef<number | null>(null);
  const unmounted = useRef(false);
  const [stationary, setStationary] = useState(false);
  const [online, setOnline] = useState(true);
  const watchId = useRef<number | null>(null);
  const flushing = useRef(false);
  const stopped = useRef(false);

  const persistQueue = useCallback(() => {
    try {
      sessionStorage.setItem(queueKey, JSON.stringify(queue.current));
    } catch {
      // Storage full or disabled: the in-memory queue still works.
    }
  }, [queueKey]);

  /** Heartbeat sent with every upload: how the GPS is doing right now. */
  const health = useCallback((): DeviceHealth | null => {
    if (watchId.current === null && lastFixAt.current === null) return null;
    return {
      fixAgeMs: lastFixAt.current === null ? null : Math.max(0, Date.now() - lastFixAt.current),
      fixAccuracyM: lastFixAccuracy.current,
      error: failedAttempts.current > 0 ? lastError.current : null,
      failedAttempts: failedAttempts.current,
    };
  }, []);

  /** `heartbeat`: send even when there is no point or status, so the server knows tracking is alive. */
  const flush = useCallback(async (heartbeat = false) => {
    if (flushing.current || stopped.current) return;
    flushing.current = true;
    try {
      // Send batches until the queue is drained, a request fails, or nothing is left to say.
      for (let first = true; ; first = false) {
        const points = queue.current.slice(0, TRACKING_CONFIG.maxPointsPerBatch);
        const nextStatus = pendingStatus.current;
        if (points.length === 0 && nextStatus === null && !(heartbeat && first)) return;
        let response: Response;
        try {
          response = await fetch("/api/tracking/report", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ points, status: nextStatus, health: health() }),
            credentials: "same-origin",
            cache: "no-store",
          });
        } catch {
          setOnline(false);
          return; // Offline: keep the queue and retry on the next tick.
        }
        setOnline(true);
        if (response.status === 401 || response.status === 403) {
          stopped.current = true;
          if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
          return;
        }
        if (!response.ok && response.status !== 400) return; // Server busy: retry later.
        // OK, or 400 (a malformed batch would fail forever): drop what was sent.
        queue.current = queue.current.slice(points.length);
        if (pendingStatus.current === nextStatus) pendingStatus.current = null;
        if (nextStatus !== null) reportedStatus.current = nextStatus;
        persistQueue();
        if (queue.current.length === 0) return;
      }
    } finally {
      flushing.current = false;
    }
  }, [persistQueue, health]);

  const report = useCallback((next: DeviceStatus) => {
    setStatus(next);
    if (reportedStatus.current === next && pendingStatus.current === null) return;
    pendingStatus.current = next;
    void flush();
  }, [flush]);

  const beacon = useCallback((next: DeviceStatus) => {
    if (stopped.current) return;
    const body = JSON.stringify({ points: queue.current.slice(0, TRACKING_CONFIG.maxPointsPerBatch), status: next, health: health() });
    const sent = typeof navigator.sendBeacon === "function" && navigator.sendBeacon("/api/tracking/report", new Blob([body], { type: "application/json" }));
    if (sent) {
      queue.current = queue.current.slice(TRACKING_CONFIG.maxPointsPerBatch);
      reportedStatus.current = next;
      persistQueue();
    }
  }, [persistQueue, health]);

  /** A fix attempt failed: an error, or a position too inaccurate to count as a valid fix. */
  const recordFailure = useCallback((kind: LocationError) => {
    failedAttempts.current += 1;
    lastError.current = kind;
  }, []);

  const onPosition = useCallback((position: GeolocationPosition) => {
    const point: QueuedPoint = {
      lat: round(position.coords.latitude, 6)!,
      lng: round(position.coords.longitude, 6)!,
      accuracyM: round(position.coords.accuracy, 1),
      speedMps: position.coords.speed !== null && position.coords.speed >= 0 ? round(position.coords.speed, 2) : null,
      headingDeg: position.coords.heading !== null && Number.isFinite(position.coords.heading) && position.coords.heading >= 0 && position.coords.heading < 360 ? round(position.coords.heading, 1) : null,
      recordedAt: Math.round(position.timestamp || Date.now()),
    };
    const now = Date.now();
    const valid = point.accuracyM === null || point.accuracyM <= TRACKING_CONFIG.maxValidFixAccuracyM;
    if (valid) {
      // A valid fix counts even when the coordinates did not change (a still device).
      lastFixAt.current = now;
      lastFixAccuracy.current = point.accuracyM;
      failedAttempts.current = 0;
      const anchor = moveAnchor.current;
      if (anchor === null || distanceM(anchor, point) > Math.max(TRACKING_CONFIG.stopRadiusM, point.accuracyM ?? 0)) {
        moveAnchor.current = { lat: point.lat, lng: point.lng, at: now };
        setStationary(false);
      }
      setFix({ lat: point.lat, lng: point.lng, accuracyM: point.accuracyM, at: point.recordedAt });
      setStatus("active");
      if (reportedStatus.current !== "active") pendingStatus.current = "active";
    } else {
      recordFailure("low_accuracy");
    }

    const previous = lastSent.current;
    const due = previous === null
      || point.recordedAt - previous.recordedAt >= TRACKING_CONFIG.reportIntervalMs
      || distanceM(previous, point) >= TRACKING_CONFIG.reportDistanceM;
    if (!due || point.recordedAt <= (previous?.recordedAt ?? 0)) {
      if (pendingStatus.current !== null) void flush();
      return;
    }
    lastSent.current = point;
    // Points outside the service region are never sent (the server drops them too).
    if (!isInServiceRegion(point)) return;
    queue.current.push(point);
    if (queue.current.length > QUEUE_MAX) queue.current = queue.current.slice(-QUEUE_MAX);
    persistQueue();
    if (pendingStatus.current !== null || queue.current.length === 1) void flush();
  }, [flush, persistQueue, recordFailure]);

  const onPositionError = useCallback((error: GeolocationPositionError) => {
    if (error.code === error.PERMISSION_DENIED) {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      report("denied");
    } else if (error.code === error.POSITION_UNAVAILABLE) {
      recordFailure("unavailable");
      report("gps_off");
    } else if (error.code === error.TIMEOUT) {
      // The watch keeps trying; the signal timer weighs the failures.
      recordFailure("timeout");
    }
  }, [report, recordFailure]);

  const startWatch = useCallback(() => {
    if (watchId.current !== null || stopped.current || unmounted.current) return;
    watchingSince.current = watchingSince.current ?? Date.now();
    // A restart by the heartbeat probe keeps the current signal status on screen.
    setStatus((current) => (current === "active" || current === "signal_lost" || current === "gps_off" ? current : "starting"));
    watchId.current = navigator.geolocation.watchPosition(onPosition, onPositionError, {
      enableHighAccuracy: true,
      maximumAge: 10_000,
      timeout: 60_000,
    });
  }, [onPosition, onPositionError]);

  /**
   * Shows the browser's camera prompt unless the camera is already granted or
   * denied (a denial can only be undone in the browser settings). Asked at
   * most once per session when the browser cannot report the camera state.
   */
  const requestCamera = useCallback(async () => {
    const cameraPermission = await queryPermission("camera");
    if (cameraPermission?.state === "granted" || cameraPermission?.state === "denied") {
      setCamera(cameraPermission.state);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      sessionStorage.setItem(CAMERA_ASKED_KEY, "1");
    } catch {
      // ignore
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      stream.getTracks().forEach((track) => track.stop());
      setCamera("granted");
    } catch (error) {
      // NotAllowedError: refused. NotFoundError/NotReadableError: no usable camera; leave the state unknown.
      if (error instanceof DOMException && error.name === "NotAllowedError") setCamera((await queryPermission("camera"))?.state ?? "denied");
    }
  }, []);

  const requestAccess = useCallback(async () => {
    setRequesting(true);
    try {
      localStorage.setItem(ACCEPTED_KEY, "1");
      sessionStorage.removeItem(DISMISS_KEY);
    } catch {
      // ignore
    }
    // Location first: getCurrentPosition shows the browser prompt.
    await new Promise<void>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => { onPosition(position); resolve(); },
        (error) => { onPositionError(error); resolve(); },
        { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 },
      );
    });
    if (watchId.current === null) {
      const geo = await queryPermission("geolocation");
      if (!geo || geo.state === "granted") startWatch();
    }
    // Camera: ask now (with the explanation on screen) so photo capture works later.
    await requestCamera();
    setRequesting(false);
    setDialogOpen(false);
  }, [onPosition, onPositionError, startWatch, requestCamera]);

  // Initial permission check: prompt at most once per session; never re-prompt after a denial.
  useEffect(() => {
    if (!window.isSecureContext || !("geolocation" in navigator)) {
      void Promise.resolve().then(() => report("unsupported"));
      return;
    }
    try {
      queue.current = JSON.parse(sessionStorage.getItem(queueKey) ?? "[]") as QueuedPoint[];
    } catch {
      queue.current = [];
    }
    let geoStatus: PermissionStatus | null = null;
    let cameraStatus: PermissionStatus | null = null;
    // Returns true when the explanation dialog was opened (it asks for the camera itself).
    const apply = (state: PermissionState | null): boolean => {
      if (state === "granted") {
        startWatch();
        return false;
      }
      if (state === "denied") {
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
        report("denied");
        return false;
      }
      // Prompt (or unknown): show the explanation unless dismissed in this session.
      const accepted = localStorage.getItem(ACCEPTED_KEY) === "1";
      const dismissed = sessionStorage.getItem(DISMISS_KEY) === "1";
      if (state === null && accepted) {
        startWatch(); // No Permissions API: the browser remembers the earlier grant.
        return false;
      }
      setStatus("prompt");
      if (dismissed) return false;
      setDialogOpen(true);
      return true;
    };
    void (async () => {
      geoStatus = await queryPermission("geolocation");
      const dialogShown = apply(geoStatus?.state ?? null);
      if (geoStatus) geoStatus.onchange = () => { apply(geoStatus?.state ?? null); };
      cameraStatus = await queryPermission("camera");
      if (cameraStatus) {
        setCamera(cameraStatus.state);
        cameraStatus.onchange = () => setCamera(cameraStatus?.state ?? "unknown");
      }
      // Camera not decided yet: ask automatically (the dialog, when open, asks instead).
      let askedThisSession = false;
      try {
        askedThisSession = sessionStorage.getItem(CAMERA_ASKED_KEY) === "1";
      } catch {
        // ignore
      }
      const undecided = !askedThisSession && (cameraStatus ? cameraStatus.state === "prompt" : true);
      if (!dialogShown && undecided) await requestCamera();
    })();
    return () => {
      if (geoStatus) geoStatus.onchange = null;
      if (cameraStatus) cameraStatus.onchange = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per mount
  }, []);

  // Heartbeat probe: browsers fire watchPosition only when the position
  // changes, and a pending request may wait for a change that never comes,
  // so a still device gets no new fixes. When none arrived for a report
  // interval, restart the watch to ask for a fresh fix (high accuracy, then
  // the network position); each attempt that fails counts toward the
  // evidence of a lost signal, and a valid fix clears it.
  useEffect(() => {
    type Outcome = LocationError | "fix" | "denied";
    const attempt = (highAccuracy: boolean) => new Promise<Outcome>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          onPosition(position);
          resolve(position.coords.accuracy <= TRACKING_CONFIG.maxValidFixAccuracyM ? "fix" : "low_accuracy");
        },
        (error) => {
          if (error.code === error.PERMISSION_DENIED) {
            onPositionError(error);
            resolve("denied");
          } else {
            resolve(error.code === error.POSITION_UNAVAILABLE ? "unavailable" : "timeout");
          }
        },
        { enableHighAccuracy: highAccuracy, timeout: highAccuracy ? 20_000 : 15_000, maximumAge: 0 },
      );
    });
    // The clearest reason wins when both attempts fail.
    const rank: Record<LocationError, number> = { unavailable: 3, low_accuracy: 2, timeout: 1 };
    const timer = window.setInterval(() => {
      if (watchId.current === null || probing.current || stopped.current || document.visibilityState !== "visible") return;
      const last = lastFixAt.current;
      if (last !== null && Date.now() - last < TRACKING_CONFIG.reportIntervalMs) return;
      probing.current = true;
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      const before = failedAttempts.current;
      void (async () => {
        const high = await attempt(true);
        const low = high === "fix" || high === "denied" ? null : await attempt(false);
        probing.current = false;
        if (high === "denied" || low === "denied" || stopped.current || unmounted.current) return;
        if (high !== "fix" && low !== "fix" && low !== null) {
          // One probe is one failed attempt, however many callbacks it took.
          failedAttempts.current = before + 1;
          lastError.current = rank[high] >= rank[low] ? high : low;
        }
        startWatch();
      })();
    }, TRACKING_CONFIG.reportIntervalMs);
    return () => window.clearInterval(timer);
  }, [onPosition, onPositionError, startWatch]);

  // Upload batches with a heartbeat, and decide on the device whether the GPS signal is lost.
  useEffect(() => {
    const flushTimer = window.setInterval(() => {
      if (watchId.current !== null || probing.current) void flush(document.visibilityState === "visible");
      else void flush();
    }, TRACKING_CONFIG.flushIntervalMs);
    const signalTimer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || (watchId.current === null && !probing.current)) return;
      const last = lastFixAt.current;
      // Waiting since the last valid fix, or since tracking (re)started if later.
      const waitingSince = Math.max(last ?? 0, watchingSince.current ?? 0);
      if (waitingSince > 0 && signalEvidence(Date.now() - waitingSince, failedAttempts.current, lastError.current)) report("signal_lost");
      const anchor = moveAnchor.current;
      setStationary(anchor !== null && last !== null && last >= anchor.at && Date.now() - anchor.at >= TRACKING_CONFIG.stopMinDurationMs);
    }, 15_000);
    const goOnline = () => { setOnline(true); void flush(true); };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.clearInterval(flushTimer);
      window.clearInterval(signalTimer);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [flush, report]);

  // Hidden or closed page: browsers stop location updates, so say "paused".
  useEffect(() => {
    const onVisibility = () => {
      if (watchId.current === null && !probing.current) return;
      if (document.visibilityState === "hidden") {
        beacon("paused");
        setStatus("paused");
      } else {
        // Nothing was observed while hidden: start counting failures afresh
        // (the last valid fix time stays true, the heartbeat reports its age).
        failedAttempts.current = 0;
        watchingSince.current = Date.now();
        setStatus("starting");
        navigator.geolocation.getCurrentPosition(onPosition, onPositionError, { enableHighAccuracy: true, timeout: 30_000, maximumAge: 10_000 });
      }
    };
    const onPageHide = () => {
      if (watchId.current !== null || probing.current) beacon("paused");
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      if (watchId.current !== null) {
        navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      }
    };
  }, [beacon, onPosition, onPositionError]);

  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; };
  }, []);

  // Keep the screen on during a trip, where supported, so tracking continues.
  useEffect(() => {
    if (!tripActive || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        if (document.visibilityState === "visible" && !cancelled) lock = await navigator.wakeLock.request("screen");
      } catch {
        // Not allowed (battery saver, unsupported): tracking still runs while visible.
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release();
    };
  }, [tripActive]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) dialog.showModal();
    if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  const dismiss = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // ignore
    }
    setDialogOpen(false);
  };

  const value = useMemo<FieldAccess>(() => ({
    status,
    fix,
    camera,
    requestAccess: () => setDialogOpen(true),
    setTripActive,
  }), [status, fix, camera]);

  // A lost connection is shown over the GPS state: the server cannot see this device.
  const display: DisplayStatus = !online && (status === "active" || status === "signal_lost") ? "connection_lost"
    : status === "active" && stationary ? "stationary"
      : status;
  const help = display === "denied" ? copy.deniedHelp
    : display === "gps_off" ? copy.gpsOffHelp
      : display === "signal_lost" ? copy.signalLostHelp
        : display === "connection_lost" ? copy.connectionLostHelp
          : display === "unsupported" ? copy.unsupportedHelp
            : null;
  const tone = display === "active" || display === "stationary" ? "tone-success" : display === "starting" || display === "paused" || display === "prompt" ? "tone-neutral" : display === "signal_lost" || display === "gps_off" || display === "connection_lost" ? "tone-warning" : "tone-danger";

  return (
    <FieldAccessContext.Provider value={value}>
      {children}
      <div className="field-access-status" role="status" aria-live="polite" aria-label={copy.statusLabel}>
        <span className={`status ${tone}`}>{copy.status[display]}</span>
        {status === "prompt" ? <button className="btn primary sm" type="button" onClick={() => setDialogOpen(true)}>{copy.enable}</button> : null}
        {help ? <p className="field-access-help">{help}</p> : null}
      </div>
      <dialog
        ref={dialogRef}
        className="modal-card field-access-dialog"
        aria-labelledby="field-access-title"
        aria-describedby="field-access-description"
        onCancel={(event) => { event.preventDefault(); if (!requesting) dismiss(); }}
      >
        <h2 id="field-access-title">{copy.dialogTitle}</h2>
        <p id="field-access-description">{copy.dialogDescription}</p>
        <div className="field-access-options">
          <section className="field-access-option">
            <strong>{copy.locationTitle}</strong>
            <span>{copy.locationDescription}</span>
            <ul>{copy.locationFeatures.map((feature) => <li key={feature}>{feature}</li>)}</ul>
          </section>
          <section className="field-access-option">
            <strong>{copy.cameraTitle}</strong>
            <span>{copy.cameraDescription}</span>
          </section>
        </div>
        <p className="field-access-note">{copy.backgroundNote}</p>
        <footer className="modal-actions">
          <button className="btn secondary" type="button" onClick={dismiss} disabled={requesting}>{copy.notNow}</button>
          <button className="btn primary" type="button" onClick={() => void requestAccess()} disabled={requesting} aria-busy={requesting || undefined}>
            {requesting ? copy.requesting : copy.allow}
          </button>
        </footer>
      </dialog>
    </FieldAccessContext.Provider>
  );
}
