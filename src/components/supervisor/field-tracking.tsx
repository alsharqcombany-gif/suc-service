"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { distanceM, isInServiceRegion, TrackFilter } from "@/features/tracking/geo";
import { signalEvidence, type DeviceHealth, type DeviceStatus, type LocationError } from "@/features/tracking/engine";
import { acquireCamera, stopStream } from "@/features/live-camera/camera";
import type { CameraState } from "@/features/live-camera/model";
import { queryPermission, questionAnswered, refusalFor } from "@/features/device-access/browser";
import { fetchOwnTripActive } from "@/features/tracking/actions";
import { DiagnosticLog, readDiagnosticsEnabled, type DiagnosticOutcome, type DiagnosticSource } from "@/features/tracking/diagnostics";
import type { Messages } from "@/i18n/types";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { CameraIcon, CancelIcon, CheckIcon, LocationIcon } from "@/components/fleet/modal-icons";
import { PermissionHelp } from "@/components/media/permission-help";
import type { Refusal } from "@/features/device-access/model";
import { GpsDiagnosticsPanel } from "./gps-diagnostics-panel";
import { LiveCameraPublisher } from "./live-camera-publisher";
import { readTimeout } from "@/lib/http/read-timeout";
import { activeTripHere, getOfflineState, keepPoints, storeRoute } from "@/features/offline/client/engine";

/**
 * Field access for trips: Location and Camera are requested only when a trip
 * is initiated — by the user (Start trip calls `prepareTrip`) or by the
 * system (an open trip reported by the server) — never on opening a page
 * (user decision 2026-12-22). Only during a trip is the device tracked with
 * `watchPosition`, batching points to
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
/** The outcome of asking for trip access: a trip proceeds only with both Location and Camera. */
export type TripAccess = Readonly<{ ok: true; fix: Fix }> | Readonly<{ ok: false; missing: "location" | "camera"; message: string }>;

type FieldAccess = Readonly<{
  status: LocalStatus;
  fix: Fix | null;
  camera: CameraState;
  requestAccess: () => void;
  setTripActive: (active: boolean) => void;
  /** Before a trip is ended without a connection: the points not sent yet are kept with it. */
  keepRoute: (tripId: string) => Promise<void>;
  /**
   * The user is starting a trip: asks for Location and Camera from this
   * gesture and starts tracking. Resolves ok with a fresh fix only when both
   * are granted (user decision 2026-12-22: no trip of any kind without
   * Location and Camera); otherwise with what is missing and the message to show.
   */
  prepareTrip: () => Promise<TripAccess>;
  /** The trip did not start (the server refused it): stop tracking unless a trip is active. */
  cancelTripStart: () => void;
  /** prepareTrip is waiting for a position. */
  locating: boolean;
  /** The photo camera is open: the live camera pauses so the device camera is not opened twice. */
  setPhotoCameraOpen: (open: boolean) => void;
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

/** What keeps a trip from starting: a refusal, or a device that cannot give a position or a picture. */
type LocationProblem = Refusal | "unavailable" | "unsupported";
type AccessCameraProblem = Refusal | "unavailable" | "in_use" | "unsupported";
type AccessProblems = Readonly<{ location: LocationProblem | null; camera: AccessCameraProblem | null }>;
const NO_PROBLEMS: AccessProblems = { location: null, camera: null };

async function cameraProblemOf(state: CameraState): Promise<AccessCameraProblem | null> {
  if (state === "granted") return null;
  if (state === "unavailable" || state === "in_use" || state === "unsupported") return state;
  return refusalFor("camera");
}

const isRefusal = (problem: LocationProblem | AccessCameraProblem | null): problem is Refusal => problem === "ask" || problem === "blocked" || problem === "device";

function round(value: number | null, digits: number): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function FieldAccessProvider({ messages, userId, children }: Readonly<{ messages: Messages; userId: string; children: ReactNode }>) {
  const copy = messages.fieldAccess;
  const [status, setStatus] = useState<LocalStatus>("starting");
  const [fix, setFix] = useState<Fix | null>(null);
  const [camera, setCamera] = useState<CameraState>("unknown");
  /** Verified camera stream shown in the dialog after the user allowed access; stopped when it closes. */
  const [cameraPreview, setCameraPreview] = useState<MediaStream | null>(null);
  const [checked, setChecked] = useState(false);
  /** What the last request ran into, until the permission changes. */
  const [problems, setProblems] = useState<AccessProblems>(NO_PROBLEMS);
  /** Start trip is waiting in the dialog: called with true to ask again (or go on), false to give up. */
  const gate = useRef<((again: boolean) => void) | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const previewRef = useRef<HTMLVideoElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [tripActive, setTripActiveState] = useState(false);
  /** The user pressed Start trip and the server has not answered yet. */
  const [tripStarting, setTripStarting] = useState(false);
  const [locating, setLocating] = useState(false);
  /** Location permission: undefined until queried, null without the Permissions API. Querying never prompts. */
  const [geoPermission, setGeoPermission] = useState<PermissionState | null | undefined>(undefined);
  /** Tracking (and asking for access) happens only while a trip is active or being started. */
  const engaged = tripActive || tripStarting;
  const engagedRef = useRef(false);
  /** prepareTrip asks the browser itself: the explanation dialog is not opened over its prompt. */
  const directRequest = useRef(false);
  const fixRef = useRef<Fix | null>(null);
  const [photoCameraOpen, setPhotoCameraOpen] = useState(false);
  // The floating bar is minimized until the end of the page content is on screen (or the user expands it).
  const endMarker = useRef<HTMLSpanElement>(null);
  const [atPageEnd, setAtPageEnd] = useState(true);
  const [floatingExpanded, setFloatingExpanded] = useState(false);
  const minimized = !atPageEnd && !floatingExpanded;
  /** The dashboard panel reports the trip from server data; once it has, the initial lookup below is ignored. */
  const tripReported = useRef(false);
  const setTripActive = useCallback((active: boolean) => {
    tripReported.current = true;
    setTripActiveState(active);
    setTripStarting(false);
  }, []);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const queueKey = `suc-tracking-queue:${userId}`;
  const queue = useRef<QueuedPoint[]>([]);
  const pendingStatus = useRef<DeviceStatus | null>(null);
  const reportedStatus = useRef<DeviceStatus | null>(null);
  const lastSent = useRef<QueuedPoint | null>(null);
  const trackFilter = useRef(new TrackFilter<QueuedPoint>(TRACKING_CONFIG.maxPathAccuracyM, TRACKING_CONFIG.maxPlausibleSpeedMps));
  /** GPS diagnostic mode (`?gps-diagnostics=1`): an in-memory log on this device only, without coordinates. */
  const diagnostics = useRef<DiagnosticLog | null>(null);
  const [diagnosticLog, setDiagnosticLog] = useState<DiagnosticLog | null>(null);
  /** Last valid fix (device clock), independent of whether the coordinates changed. */
  const lastFixAt = useRef<number | null>(null);
  const lastFixAccuracy = useRef<number | null>(null);
  /** Failed fix attempts since the last valid fix, and the latest failure. */
  const failedAttempts = useRef(0);
  /** Pending "GPS off" report, cancelled by a valid fix within the grace time. */
  const gpsOffTimer = useRef<number | null>(null);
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
  /** Beacons sent so far: a report that a beacon overtook no longer says what the server was told last. */
  const beacons = useRef(0);
  /** The page is closing (or kept aside by the browser): "paused" was its last word. */
  const leaving = useRef(false);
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
        const beaconsBefore = beacons.current;
        if (points.length === 0 && nextStatus === null && !(heartbeat && first)) return;
        // Without a connection (or while the trip itself waits on this device) the route is kept with the trip.
        if (points.length > 0 && await keepPoints(points)) {
          const kept = new Set(points);
          queue.current = queue.current.filter((point) => !kept.has(point));
          persistQueue();
          if (getOfflineState().online) continue;
          setOnline(false);
          return;
        }
        let response: Response;
        try {
          response = await fetch("/api/tracking/report", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ points, status: nextStatus, health: health() }),
            credentials: "same-origin",
            cache: "no-store",
            // A hung request would stop tracking for good. Sending the same points again is safe: one per person and time.
            signal: readTimeout(),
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
        // By point, not by count: a beacon or the size limit may have shortened the queue while this request was on its way.
        const sent = new Set(points);
        queue.current = queue.current.filter((point) => !sent.has(point));
        // Hidden meanwhile: the beacon's "paused" is the newer word. Taking this one as the last left the server
        // on "paused" after the return, because the page believed "active" had already been said.
        if (beacons.current === beaconsBefore) {
          if (pendingStatus.current === nextStatus) pendingStatus.current = null;
          if (nextStatus !== null) reportedStatus.current = nextStatus;
        }
        persistQueue();
        // The next round sends what is left, or a status that came up meanwhile, and otherwise ends.
      }
    } finally {
      flushing.current = false;
    }
  }, [persistQueue, health]);

  const keepRoute = useCallback(async (tripId: string) => {
    const points = [...queue.current];
    if (!(await storeRoute(tripId, points))) return;
    const kept = new Set(points);
    queue.current = queue.current.filter((point) => !kept.has(point));
    persistQueue();
  }, [persistQueue]);

  const report = useCallback((next: DeviceStatus) => {
    if (leaving.current) return;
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
      beacons.current += 1;
      pendingStatus.current = null; // Whatever was still waiting to be said is older than this.
      reportedStatus.current = next;
      persistQueue();
    }
  }, [persistQueue, health]);

  /** A fix attempt failed: an error, or a position too inaccurate to count as a valid fix. */
  const recordFailure = useCallback((kind: LocationError) => {
    failedAttempts.current += 1;
    lastError.current = kind;
  }, []);

  const logError = useCallback((source: DiagnosticSource, outcome: "timeout" | "unavailable") => {
    diagnostics.current?.push({
      at: Date.now(), source, outcome, accuracyM: null, signal: false, reportedSpeedMps: null,
      distanceM: null, speedMps: null, gapMs: null, confirmedJump: false, fixAgeMs: null,
    });
  }, []);

  const onPosition = useCallback((position: GeolocationPosition, source: DiagnosticSource = "watch") => {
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
      if (gpsOffTimer.current !== null) { window.clearTimeout(gpsOffTimer.current); gpsOffTimer.current = null; }
      const anchor = moveAnchor.current;
      if (anchor === null || distanceM(anchor, point) > Math.max(TRACKING_CONFIG.stopRadiusM, point.accuracyM ?? 0)) {
        moveAnchor.current = { lat: point.lat, lng: point.lng, at: now };
        setStationary(false);
      }
      fixRef.current = { lat: point.lat, lng: point.lng, accuracyM: point.accuracyM, at: point.recordedAt };
      setFix(fixRef.current);
      setStatus("active");
      // Against what the server will know once a report on its way has arrived: right after a refusal, the
      // first position used to be skipped here and the server said "denied" until the next one.
      if ((pendingStatus.current ?? reportedStatus.current) !== "active") pendingStatus.current = "active";
    } else {
      recordFailure("low_accuracy");
    }

    // Only accurate fixes that fit the track become path points: Wi-Fi / cell
    // positions and GPS jumps keep the signal alive but are never sent.
    let queued = false;
    const decision = trackFilter.current.evaluate(point);
    let outcome: DiagnosticOutcome = decision.rejection ?? "not_due";
    for (const accepted of decision.kept) {
      const previous = lastSent.current;
      const due = previous === null
        || accepted.recordedAt - previous.recordedAt >= TRACKING_CONFIG.reportIntervalMs
        || distanceM(previous, accepted) >= TRACKING_CONFIG.reportDistanceM;
      if (!due || accepted.recordedAt <= (previous?.recordedAt ?? 0)) continue;
      lastSent.current = accepted;
      // Points outside the service region are never sent (the server drops them too).
      if (!isInServiceRegion(accepted)) {
        if (accepted === point) outcome = "outside_region";
        continue;
      }
      queue.current.push(accepted);
      queued = true;
      if (accepted === point) outcome = "sent";
    }
    diagnostics.current?.push({
      at: point.recordedAt,
      source,
      outcome,
      accuracyM: point.accuracyM,
      signal: valid,
      reportedSpeedMps: point.speedMps,
      distanceM: decision.distanceM,
      speedMps: decision.speedMps,
      gapMs: decision.gapMs,
      confirmedJump: decision.confirmedJump,
      fixAgeMs: Math.max(0, now - point.recordedAt),
    });
    if (!queued) {
      if (pendingStatus.current !== null) void flush();
      return;
    }
    if (queue.current.length > QUEUE_MAX) queue.current = queue.current.slice(-QUEUE_MAX);
    persistQueue();
    if (pendingStatus.current !== null || queue.current.length === 1) void flush();
  }, [flush, persistQueue, recordFailure]);

  useEffect(() => {
    if (!readDiagnosticsEnabled()) return;
    diagnostics.current = new DiagnosticLog();
    setDiagnosticLog(diagnostics.current);
  }, []);

  const onPositionError = useCallback((error: GeolocationPositionError, source: DiagnosticSource = "watch") => {
    // Browsers answer a closing page's request with "refused": the department saw a refusal nobody had made.
    if (leaving.current) return;
    if (error.code === error.PERMISSION_DENIED) {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      report("denied");
    } else if (error.code === error.POSITION_UNAVAILABLE) {
      logError(source, "unavailable");
      recordFailure("unavailable");
      // Reported only when no valid fix follows within the grace time (brief blips are not GPS off).
      if (gpsOffTimer.current === null) {
        const since = Date.now();
        gpsOffTimer.current = window.setTimeout(() => {
          gpsOffTimer.current = null;
          if (unmounted.current || stopped.current || (lastFixAt.current !== null && lastFixAt.current >= since)) return;
          report("gps_off");
        }, TRACKING_CONFIG.gpsOffGraceMs);
      }
    } else if (error.code === error.TIMEOUT) {
      // The watch keeps trying; the signal timer weighs the failures.
      logError(source, "timeout");
      recordFailure("timeout");
    }
  }, [report, recordFailure, logError]);

  const startWatch = useCallback(() => {
    if (watchId.current !== null || stopped.current || unmounted.current || !engagedRef.current) return;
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
   * Requests the camera with getUserMedia({ video: true }), independently of
   * Location, and verifies that a live video track was obtained. Returns the
   * stream (the caller stops it) or null with the failure recorded in `camera`:
   * denied, unavailable (no camera), in_use (held by another app), or
   * unsupported (no secure context / API).
   */
  const requestCamera = useCallback(async (): Promise<MediaStream | null> => {
    try {
      sessionStorage.setItem(CAMERA_ASKED_KEY, "1");
    } catch {
      // ignore
    }
    const result = await acquireCamera(true);
    const problem = await cameraProblemOf(result.state);
    // A question closed without an answer can be asked again: not "denied".
    setCamera(problem === "ask" ? "prompt" : result.state);
    setProblems((current) => ({ ...current, camera: problem }));
    return result.stream;
  }, []);

  const requestAccess = useCallback(async () => {
    setRequesting(true);
    try {
      localStorage.setItem(ACCEPTED_KEY, "1");
      sessionStorage.removeItem(DISMISS_KEY);
    } catch {
      // ignore
    }
    // Location first, then the camera: a phone shows one permission question at a time. They are still handled
    // independently: a refused Location never keeps the camera from being asked for, or the reverse.
    // The camera result (and its live preview) is shown as soon as it is known; Location may take longer.
    const locationRequest = "geolocation" in navigator
      ? new Promise<LocationProblem | null>((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (position) => { onPosition(position, "initial"); resolve(null); },
          (error) => { onPositionError(error, "initial"); resolve(error.code === error.PERMISSION_DENIED ? refusalFor("location") : "unavailable"); },
          { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 },
        );
      }).then((location) => {
        setProblems((current) => ({ ...current, location }));
        if (location === "ask") setStatus("prompt");
      })
      : Promise.resolve();
    const cameraRequest = questionAnswered("location", locationRequest).then(requestCamera).then((stream) => {
      setCameraPreview(stream);
      setChecked(true);
    });
    await Promise.all([cameraRequest, locationRequest]);
    if (watchId.current === null && "geolocation" in navigator) {
      const geo = await queryPermission("location");
      if (!geo || geo.state === "granted") startWatch();
    }
    setRequesting(false);
  }, [onPosition, onPositionError, startWatch, requestCamera]);

  /** Asks for the camera once per session when the browser has not decided yet (a trip is on). */
  const askCameraIfUndecided = useCallback(async () => {
    try {
      if (sessionStorage.getItem(CAMERA_ASKED_KEY) === "1") return;
    } catch {
      // ignore
    }
    const cameraPermission = await queryPermission("camera");
    if (cameraPermission && cameraPermission.state !== "prompt") return;
    stopStream(await requestCamera());
  }, [requestCamera]);

  /** Opens the camera once to verify access (prompting when undecided), then releases it. */
  const verifyCamera = useCallback(async (): Promise<AccessCameraProblem | null> => {
    try {
      sessionStorage.setItem(CAMERA_ASKED_KEY, "1");
    } catch {
      // ignore
    }
    const result = await acquireCamera(true);
    stopStream(result.stream);
    const problem = await cameraProblemOf(result.state);
    setCamera(problem === "ask" ? "prompt" : result.state);
    return problem;
  }, []);

  // On mount only read the permission states (this never prompts) and the saved queue. They are read again on
  // returning to the page: the person may come back from the settings, and not every browser reports the change.
  useEffect(() => {
    if (!window.isSecureContext || !("geolocation" in navigator)) {
      void Promise.resolve().then(() => setStatus("unsupported"));
      return;
    }
    try {
      queue.current = JSON.parse(sessionStorage.getItem(queueKey) ?? "[]") as QueuedPoint[];
    } catch {
      queue.current = [];
    }
    let geoStatus: PermissionStatus | null = null;
    let cameraStatus: PermissionStatus | null = null;
    let cancelled = false;
    void (async () => {
      geoStatus = await queryPermission("location");
      if (cancelled) return;
      setGeoPermission(geoStatus?.state ?? null);
      if (geoStatus) geoStatus.onchange = () => setGeoPermission(geoStatus?.state ?? null);
      cameraStatus = await queryPermission("camera");
      if (cancelled) return;
      if (cameraStatus) {
        setCamera(cameraStatus.state);
        cameraStatus.onchange = () => setCamera(cameraStatus?.state ?? "unknown");
      } else if (!navigator.mediaDevices?.getUserMedia) {
        setCamera("unsupported");
      }
    })();
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      void Promise.all([queryPermission("location"), queryPermission("camera")]).then(([location, cameraNow]) => {
        if (cancelled) return;
        if (location) setGeoPermission(location.state);
        // Only a change of the permission itself: a camera that is allowed but busy or missing stays reported as such.
        if (cameraNow) setCamera((current) => (current === "in_use" || current === "unavailable" ? current : cameraNow.state));
      });
    };
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onReturn);
      if (geoStatus) geoStatus.onchange = null;
      if (cameraStatus) cameraStatus.onchange = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per mount
  }, []);

  // A trip is active or starting: track, or ask for access (at most once per session; never re-prompt
  // after a denial). No trip: stop tracking and ask for nothing.
  useEffect(() => {
    engagedRef.current = engaged;
    if (geoPermission === undefined || !window.isSecureContext || !("geolocation" in navigator)) return;
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) apply(); });
    return () => { cancelled = true; };
    function apply() {
      let accepted = false;
      let dismissed = false;
      try {
        accepted = localStorage.getItem(ACCEPTED_KEY) === "1";
        dismissed = sessionStorage.getItem(DISMISS_KEY) === "1";
      } catch {
        // ignore
      }
      if (!engaged) {
        if (watchId.current !== null) {
          navigator.geolocation.clearWatch(watchId.current);
          watchId.current = null;
          void flush();
        }
        setStatus(geoPermission === "denied" ? "denied" : geoPermission === "prompt" || (geoPermission === null && !accepted) ? "prompt" : "starting");
        return;
      }
      if (geoPermission === "denied") {
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
        report("denied");
        if (!directRequest.current) void askCameraIfUndecided();
        return;
      }
      if (geoPermission === "granted" || (geoPermission === null && accepted)) {
        // No Permissions API: the browser remembers the earlier grant.
        startWatch();
        if (!directRequest.current) void askCameraIfUndecided();
        return;
      }
      // Prompt (or unknown): explain first (the dialog asks for the camera too), unless dismissed this session.
      setStatus("prompt");
      if (!dismissed && !directRequest.current) setDialogOpen(true);
    }
  }, [engaged, geoPermission, startWatch, report, flush, askCameraIfUndecided]);

  /** A fresh valid fix for a trip start, or why there is none. */
  const obtainFix = useCallback(async (): Promise<Fix | "denied" | "unavailable" | "unsupported"> => {
    const current = fixRef.current;
    if (watchId.current !== null && current && Date.now() - current.at < 60_000) return current;
    if (!window.isSecureContext || !("geolocation" in navigator)) return "unsupported";
    const before = fixRef.current;
    const answer = await new Promise<"ok" | "denied" | "unavailable">((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => { onPosition(position, "initial"); resolve("ok"); },
        (error) => { onPositionError(error, "initial"); resolve(error.code === error.PERMISSION_DENIED ? "denied" : "unavailable"); },
        { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 },
      );
    });
    if (answer !== "ok") return answer;
    startWatch();
    // An inaccurate first position: give the watch a little time for a valid fix.
    for (let waited = 0; fixRef.current === before && waited < 20_000 && !unmounted.current; waited += 500) {
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    return fixRef.current !== before && fixRef.current ? fixRef.current : "unavailable";
  }, [onPosition, onPositionError, startWatch]);

  const prepareTrip = useCallback(async (): Promise<TripAccess> => {
    directRequest.current = true;
    engagedRef.current = true;
    setTripStarting(true);
    setLocating(true);
    try {
      localStorage.setItem(ACCEPTED_KEY, "1");
    } catch {
      // ignore
    }
    const finish = (result: TripAccess): TripAccess => {
      directRequest.current = false;
      gate.current = null;
      setGateOpen(false);
      setProblems(NO_PROBLEMS);
      // No trip: tracking stops again.
      if (!result.ok) setTripStarting(false);
      return result;
    };
    for (;;) {
      // The click (Start trip, or Try again) asks for Location, then the camera: a phone shows one question at a time.
      // The camera does not wait for the first position, only for the Location question. The trip needs both.
      setLocating(true);
      const fix = obtainFix();
      const [location, cameraProblem] = await Promise.all([fix, questionAnswered("location", fix).then(verifyCamera)]);
      const locationProblem: LocationProblem | null = typeof location !== "string" ? null : location === "denied" ? await refusalFor("location") : location;
      setLocating(false);
      if (typeof location !== "string" && cameraProblem === null) return finish({ ok: true, fix: location });
      // Refused: the dialog says what to do and the start waits there, so allowing it goes on with the trip.
      setProblems({ location: locationProblem, camera: cameraProblem });
      const again = !unmounted.current && await new Promise<boolean>((resolve) => {
        gate.current = resolve;
        setGateOpen(true);
      });
      gate.current = null;
      if (!again) return finish(locationProblem !== null ? { ok: false, missing: "location", message: copy.tripNeedsLocation } : { ok: false, missing: "camera", message: copy.tripNeedsCamera });
    }
  }, [obtainFix, verifyCamera, copy]);

  // Start trip is waiting and the permission it lacked is now allowed (in the browser's settings, say): go on by itself.
  useEffect(() => {
    if (!gateOpen || locating) return;
    const refusedLocation = isRefusal(problems.location), refusedCamera = isRefusal(problems.camera);
    if (!refusedLocation && !refusedCamera) return;
    let cancelled = false;
    const check = async () => {
      const [location, cameraNow] = await Promise.all([queryPermission("location"), queryPermission("camera")]);
      if (cancelled || document.visibilityState !== "visible") return;
      // "Device": the site was already allowed, so only trying again can tell; that is left to the button.
      const allowed = (refused: boolean, problem: LocationProblem | AccessCameraProblem | null, state: PermissionState | undefined) => !refused || (problem !== "device" && state === "granted");
      if (allowed(refusedLocation, problems.location, location?.state) && allowed(refusedCamera, problems.camera, cameraNow?.state)) gate.current?.(true);
    };
    const onChange = () => void check();
    const watched: PermissionStatus[] = [];
    void Promise.all([queryPermission("location"), queryPermission("camera")]).then((list) => {
      if (cancelled) return;
      for (const permission of list) if (permission) { permission.addEventListener("change", onChange); watched.push(permission); }
    });
    document.addEventListener("visibilitychange", onChange);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onChange);
      for (const permission of watched) permission.removeEventListener("change", onChange);
    };
  }, [gateOpen, locating, problems]);

  // An open trip without Location or Camera cannot proceed: the access dialog opens (whatever was
  // dismissed earlier) and says so, until both are allowed.
  const locationMissing = status === "prompt" || status === "denied" || status === "unsupported";
  const cameraMissing = camera === "prompt" || camera === "denied" || camera === "unavailable" || camera === "unsupported";
  const tripAccessMissing = tripActive && geoPermission !== undefined && (locationMissing || cameraMissing);
  useEffect(() => {
    if (!tripAccessMissing || directRequest.current) return;
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled && !directRequest.current) setDialogOpen(true); });
    return () => { cancelled = true; };
  }, [tripAccessMissing]);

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
          onPosition(position, highAccuracy ? "probe_high" : "probe_low");
          resolve(position.coords.accuracy <= TRACKING_CONFIG.maxValidFixAccuracyM ? "fix" : "low_accuracy");
        },
        (error) => {
          if (error.code === error.PERMISSION_DENIED) {
            onPositionError(error);
            resolve("denied");
          } else {
            const kind = error.code === error.POSITION_UNAVAILABLE ? "unavailable" : "timeout";
            logError(highAccuracy ? "probe_high" : "probe_low", kind);
            resolve(kind);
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
  }, [onPosition, onPositionError, startWatch, logError]);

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
        // The watch may have been frozen with the page and answer only once the device moves: start a new one,
        // or a person standing still stayed "paused" until the next heartbeat probe (QA 2026-12-26).
        if (watchId.current !== null) {
          navigator.geolocation.clearWatch(watchId.current);
          watchId.current = null;
          startWatch();
        }
        navigator.geolocation.getCurrentPosition((position) => onPosition(position, "resume"), (error) => onPositionError(error, "resume"), { enableHighAccuracy: true, timeout: 30_000, maximumAge: 10_000 });
      }
    };
    const onPageHide = () => {
      if (watchId.current !== null || probing.current) beacon("paused");
      leaving.current = true;
    };
    const onPageShow = (event: PageTransitionEvent) => {
      leaving.current = false;
      if (!event.persisted || !engagedRef.current) return;
      // Back without a reload: whatever the browser answered meanwhile was ignored, so ask it again.
      void queryPermission("location").then((permission) => {
        if (leaving.current || unmounted.current || !engagedRef.current) return;
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
        if (permission?.state === "denied") report("denied");
        else startWatch();
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      if (watchId.current !== null) {
        navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      }
    };
  }, [beacon, onPosition, onPositionError, report, startWatch]);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      gate.current?.(false);
      if (gpsOffTimer.current !== null) window.clearTimeout(gpsOffTimer.current);
      gpsOffTimer.current = null;
    };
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
    const open = dialogOpen || gateOpen;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [dialogOpen, gateOpen]);

  const closePreview = useCallback(() => {
    setCameraPreview((current) => {
      stopStream(current);
      return null;
    });
    setChecked(false);
  }, []);

  const dismiss = () => {
    // Start trip is waiting here: it gives up and says why.
    if (gateOpen) return gate.current?.(false);
    try {
      sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // ignore
    }
    closePreview();
    setDialogOpen(false);
  };

  const finish = () => {
    closePreview();
    setDialogOpen(false);
  };

  // Both allowed meanwhile (in the browser's settings): the dialog that asked for them has nothing left to say.
  const nothingMissing = !tripAccessMissing;
  useEffect(() => {
    if (!nothingMissing || requesting || checked) return;
    let cancelled = false;
    void Promise.resolve().then(() => { if (!cancelled) setDialogOpen(false); });
    return () => { cancelled = true; };
  }, [nothingMissing, requesting, checked]);

  useEffect(() => {
    const video = previewRef.current;
    if (!video) return;
    video.srcObject = cameraPreview;
    if (cameraPreview) void video.play().catch(() => undefined);
  }, [cameraPreview]);

  // The preview camera never stays on in the background or after leaving.
  useEffect(() => {
    if (!cameraPreview) return;
    const onHidden = () => { if (document.visibilityState === "hidden") closePreview(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", closePreview);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", closePreview);
      stopStream(cameraPreview);
    };
  }, [cameraPreview, closePreview]);

  const value = useMemo<FieldAccess>(() => ({
    status,
    fix,
    camera,
    requestAccess: () => setDialogOpen(true),
    setTripActive,
    keepRoute,
    setPhotoCameraOpen,
    prepareTrip,
    cancelTripStart: () => setTripStarting(false),
    locating,
  }), [status, fix, camera, setTripActive, keepRoute, prepareTrip, locating]);

  // Pages without the trip panel still need to know about an open trip (live camera, wake lock).
  useEffect(() => {
    let cancelled = false;
    // A trip started on this device that the server does not know yet counts too; without a connection the device says.
    void fetchOwnTripActive().then((active) => active || activeTripHere(userId, true), () => activeTripHere(userId, false)).then((active) => {
      if (!cancelled && !tripReported.current) setTripActiveState(active);
    });
    return () => { cancelled = true; };
  }, [userId]);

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
  const cameraHelp = camera === "denied" ? copy.cameraHelp.denied
    : camera === "in_use" ? copy.cameraHelp.in_use
      : camera === "unavailable" ? copy.cameraHelp.unavailable
        : camera === "unsupported" ? copy.cameraHelp.unsupported
          : null;
  const cameraTone = camera === "granted" ? "tone-success" : camera === "denied" ? "tone-danger" : camera === "in_use" || camera === "unavailable" || camera === "unsupported" ? "tone-warning" : "tone-neutral";
  // A camera that can still be asked for (or retried) gets its own button, whatever the Location state.
  const cameraCanRequest = camera === "prompt" || camera === "unknown" || camera === "in_use" || camera === "unavailable";
  const tone = display === "active" || display === "stationary" ? "tone-success" : display === "starting" || display === "paused" || display === "prompt" ? "tone-neutral" : display === "signal_lost" || display === "gps_off" || display === "connection_lost" ? "tone-warning" : "tone-danger";

  // What the dialog explains: the last request's outcome, or a permission the browser already reports as blocked.
  const busy = requesting || (gateOpen && locating);
  const locationProblem: LocationProblem | null = geoPermission === "granted" && (problems.location === "ask" || problems.location === "blocked") ? null
    : problems.location ?? (geoPermission === "denied" ? "blocked" : status === "unsupported" ? "unsupported" : null);
  const cameraProblem: AccessCameraProblem | null = camera === "granted" && problems.camera !== "device" ? null
    : problems.camera ?? (camera === "denied" ? "blocked" : camera === "unavailable" || camera === "in_use" || camera === "unsupported" ? camera : null);
  const anyProblem = locationProblem !== null || cameraProblem !== null;
  const showOutcome = checked || gateOpen;

  useEffect(() => {
    const marker = endMarker.current;
    if (!marker || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      setAtPageEnd(entry.isIntersecting);
      // Leaving the end again minimizes a bar the user had expanded by hand.
      if (!entry.isIntersecting) setFloatingExpanded(false);
    });
    observer.observe(marker);
    return () => observer.disconnect();
  }, []);

  return (
    <FieldAccessContext.Provider value={value}>
      {children}
      {diagnosticLog ? <GpsDiagnosticsPanel log={diagnosticLog} copy={messages.gpsDiagnostics} /> : null}
      {/* Marks the end of the page content: placed before the bar so expanding it never hides the marker again. */}
      <span ref={endMarker} className="field-floating-end" aria-hidden="true" />
      {/* One floating stack so the camera-sharing card and the status pill never overlap; shown only during an active trip. */}
      {tripActive ? (
      <div className={`field-floating${minimized ? " is-minimized" : ""}`}>
      {!atPageEnd ? (
        <button
          type="button"
          className="field-floating-toggle"
          aria-expanded={!minimized}
          aria-label={minimized ? copy.showDetails : copy.hideDetails}
          title={minimized ? copy.showDetails : copy.hideDetails}
          onClick={() => setFloatingExpanded((value) => !value)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d={minimized ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} /></svg>
        </button>
      ) : null}
      <LiveCameraPublisher userId={userId} active={!photoCameraOpen && !cameraPreview} allowed={camera === "granted"} messages={messages} />
      <div className="field-access-status" role="status" aria-live="polite" aria-label={copy.statusLabel}>
        <span className={`status ${tone}`}>{copy.status[display]}</span>
        {status === "prompt" || status === "denied" ? <button className="btn primary sm" type="button" onClick={() => setDialogOpen(true)}>{copy.enable}</button> : null}
        {help ? <p className="field-access-help">{help}</p> : null}
        <span className={`status ${cameraTone}`}>{copy.cameraStatus[camera]}</span>
        {(cameraCanRequest || camera === "denied") && status !== "prompt" && status !== "denied" ? <button className="btn secondary sm" type="button" onClick={() => setDialogOpen(true)}>{copy.enableCamera}</button> : null}
        {cameraHelp ? <p className="field-access-help">{cameraHelp}</p> : null}
      </div>
      </div>
      ) : null}
      <dialog
        ref={dialogRef}
        className="modal-card fleet-modal field-access-dialog"
        aria-labelledby="field-access-title"
        aria-describedby="field-access-description"
        onCancel={(event) => { event.preventDefault(); if (!busy) { if (checked && !gateOpen) finish(); else dismiss(); } }}
      >
        <ModalHeader titleId="field-access-title" title={copy.dialogTitle} description={copy.dialogDescription} descriptionId="field-access-description" icon={<LocationIcon />} />
        <div className="modal-body">
        {gateOpen && anyProblem ? <p className="notice tone-danger" role="alert">{locationProblem !== null ? copy.tripNeedsLocation : copy.tripNeedsCamera}</p>
          : tripAccessMissing ? <p className="notice tone-danger" role="alert">{copy.tripNeedsAccess}</p> : null}
        <div className="field-access-options">
          <section className="field-access-option">
            <strong>{copy.locationTitle}</strong>
            {isRefusal(locationProblem) ? (
              <><span className="status tone-danger">{copy.status[locationProblem === "ask" ? "prompt" : "denied"]}</span><PermissionHelp messages={messages} permission="location" refusal={locationProblem} /></>
            ) : locationProblem !== null ? (
              <><span className="status tone-warning">{copy.status[locationProblem === "unsupported" ? "unsupported" : "gps_off"]}</span><span>{locationProblem === "unsupported" ? copy.unsupportedHelp : copy.gpsOffHelp}</span></>
            ) : showOutcome ? (
              <span className={`status ${gateOpen ? "tone-success" : tone}`}>{copy.status[gateOpen ? "active" : display]}</span>
            ) : (
              <><span>{copy.locationDescription}</span><ul>{copy.locationFeatures.map((feature) => <li key={feature}>{feature}</li>)}</ul></>
            )}
          </section>
          <section className="field-access-option">
            <strong>{copy.cameraTitle}</strong>
            {showOutcome || cameraProblem !== null ? <span className={`status ${cameraTone}`}>{copy.cameraStatus[camera]}</span> : <span>{copy.cameraDescription}</span>}
            {isRefusal(cameraProblem) ? <PermissionHelp messages={messages} permission="camera" refusal={cameraProblem} /> : cameraProblem !== null ? <span>{copy.cameraHelp[cameraProblem]}</span> : null}
            {checked && cameraPreview ? <span>{copy.cameraWorks}</span> : null}
            <video ref={previewRef} className="field-access-preview" playsInline muted aria-label={copy.cameraPreviewLabel} hidden={!cameraPreview} />
          </section>
        </div>
        <p className="field-access-note">{copy.backgroundNote}</p>
        <ModalActions>
          {checked && !gateOpen && !anyProblem && !requesting ? (
            <button className="btn primary" type="button" onClick={finish}><CheckIcon />{copy.done}</button>
          ) : (
            <>
              {/* The request starts inside this click; blocked permissions are tried too, in case they were just allowed. */}
              <button className="btn primary" type="button" onClick={() => { if (gateOpen) gate.current?.(true); else { closePreview(); void requestAccess(); } }} disabled={busy} aria-busy={busy || undefined}>
                {locationProblem === null && cameraProblem !== null ? <CameraIcon /> : <LocationIcon />}{busy ? copy.requesting : anyProblem ? copy.retry : copy.allow}
              </button>
              <button className="btn secondary" type="button" onClick={checked && !gateOpen ? finish : dismiss} disabled={busy}><CancelIcon />{copy.notNow}</button>
            </>
          )}
        </ModalActions>
        </div>
      </dialog>
    </FieldAccessContext.Provider>
  );
}
