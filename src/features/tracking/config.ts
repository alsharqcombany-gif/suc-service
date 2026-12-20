/**
 * Field-tracking thresholds (defaults chosen by the user on 2026-12-06).
 * The server is authoritative for detection; the device values only decide
 * how often it sends points and when it reports a lost signal.
 */
export const TRACKING_CONFIG = {
  /** Device: send a point at least this often while moving or still… */
  reportIntervalMs: 30_000,
  /** …or as soon as it moved this far since the last sent point. */
  reportDistanceM: 50,
  /** Device: how often the batch of buffered points is uploaded, with a heartbeat even when no point is due. */
  flushIntervalMs: 30_000,

  /**
   * GPS signal. Browsers send no position while a device stands still, so
   * silence alone is never a lost signal: it needs failed fix attempts.
   * A valid fix is a position whose accuracy is within this limit.
   */
  maxValidFixAccuracyM: 1_000,
  /** Consecutive failed fix attempts (error or inaccurate fix) required before a signal can be lost. */
  minFailedFixAttempts: 3,
  /**
   * Device: "position unavailable" becomes `gps_off` only when no valid fix follows within this
   * time. Browsers report brief unavailable blips between fixes; reporting each one made the
   * status flap between GPS off and active (QA 2026-12-15).
   */
  gpsOffGraceMs: 10_000,
  /** Device: no valid fix for this long, with explicit failures (position unavailable or inaccurate) → `signal_lost`. */
  deviceSignalLostMs: 2 * 60_000,
  /** Device and server: no valid fix for this long when the attempts only timed out → `signal_lost`. */
  serverSignalLostMs: 5 * 60_000,
  /** Server: no heartbeat for this long from an active device → connection lost (not a GPS fault). */
  serverConnectionLostMs: 3 * 60_000,

  /** Stop: the device stays within this radius… */
  stopRadiusM: 50,
  /** …for at least this long. */
  stopMinDurationMs: 5 * 60_000,
  /** An ongoing stop longer than this raises one `long_stop` event. */
  longStopMs: 30 * 60_000,

  /** Route deviation: farther than this from the planned line… */
  routeDeviationM: 1_000,
  /** …and back on route once within this distance (hysteresis). */
  routeResumeM: 800,

  /** Geofence exit needs this extra margin beyond the radius (GPS jitter). */
  geofenceExitMarginM: 25,

  /** Fixes less accurate than this are stored but not used for detection. */
  maxDetectionAccuracyM: 100,

  /**
   * Path quality. Only fixes at least this accurate are sent and drawn as the
   * path: Wi-Fi / cell-tower positions (often 100 m–1 km off) keep the signal
   * alive but would draw the supervisor across buildings and fields.
   */
  maxPathAccuracyM: 50,
  /** A jump between two fixes faster than this (after allowing for their accuracy) is a GPS glitch, not movement (~200 km/h). */
  maxPlausibleSpeedMps: 55,

  /**
   * Raw GPS retention (location_reports, tracking_events). The database job
   * `suc-gps-retention` reads `public.retention_settings.gps_history`; this is
   * only the fallback when that row cannot be read. Trips are never purged.
   */
  retentionDays: 30,

  /**
   * A trip open longer than this is listed for Admin and Follow-up (Trips page), raises an urgent
   * notification for Follow-up, and may be closed by them (`trips:close`, user decision 2026-12-20;
   * it was 12 hours and never closed before).
   */
  staleTripHours: 3,
  /** The database closes a trip still open after this long, whatever anybody did (`trip_monitor_run`, which holds the actual limit). Display only. */
  autoCloseTripHours: 5,

  /** How many months back the movement history lists trips (trips are permanent; their routes expire). */
  historyMonths: 24,

  /** Upload limits. */
  maxPointsPerBatch: 120,
  /** Points older than this are rejected (stale offline queues). */
  maxPointAgeMs: 24 * 60 * 60_000,
  /** Allowed device clock skew into the future. */
  maxFutureSkewMs: 2 * 60_000,
} as const;

/** Saudi Arabia: the service area. */
export const SAUDI_BOUNDS = { minLat: 16.0, maxLat: 32.2, minLng: 34.4, maxLng: 55.7 } as const;

/** Egypt: allowed for testing only (user decision, 2026-12-06). Remove it here and in the database to end testing. */
export const EGYPT_TEST_BOUNDS = { minLat: 22.0, maxLat: 31.7, minLng: 24.7, maxLng: 36.9 } as const;

/** Where locations are accepted; must match `public.tracking_point_allowed` (20261206170000_tracking_test_region.sql). */
export const SERVICE_REGIONS = [SAUDI_BOUNDS, EGYPT_TEST_BOUNDS] as const;
