import { TRACKING_CONFIG } from "./config";
import type { TrackRejection } from "./geo";

/**
 * GPS diagnostic mode for real-world testing (on the supervisor's own device).
 * Every fix and location error is logged with what the track filter decided
 * and why. The log holds no coordinates, only accuracy, distances, speeds and
 * times; it lives in memory on the device, is never uploaded, and is gone when
 * the page closes. Turn it on with `?gps-diagnostics=1` and off with `=0`.
 */

export const DIAGNOSTICS_PARAM = "gps-diagnostics";
const DIAGNOSTICS_KEY = "suc-gps-diagnostics";
const LOG_MAX = 2000;

/** Where a fix came from: the continuous watch, the first request, the heartbeat probe (GPS, then network), or a page shown again. */
export type DiagnosticSource = "watch" | "initial" | "probe_high" | "probe_low" | "resume";
/** Accepted fixes: sent, or kept but not due yet (interval and distance not reached), or outside the service region. */
export type AcceptedOutcome = "sent" | "not_due" | "outside_region";
export type DiagnosticOutcome = AcceptedOutcome | TrackRejection | "timeout" | "unavailable";

export type DiagnosticEntry = Readonly<{
  seq: number;
  /** Fix time (device clock), or when the error arrived. */
  at: number;
  source: DiagnosticSource;
  outcome: DiagnosticOutcome;
  /** Reported accuracy radius; null for errors and when the browser gives none. */
  accuracyM: number | null;
  /** The fix counts as GPS signal (accuracy within `maxValidFixAccuracyM`), whether or not it is accurate enough for the path. */
  signal: boolean;
  /** Speed reported by the device, m/s. */
  reportedSpeedMps: number | null;
  /** From the last accepted fix: distance, accuracy-adjusted speed, and time. */
  distanceM: number | null;
  speedMps: number | null;
  gapMs: number | null;
  /** This fix confirmed a jump held before it (the device really moved). */
  confirmedJump: boolean;
  /** How old the fix was when it arrived (cached positions). */
  fixAgeMs: number | null;
}>;

export const ACCEPTED: readonly DiagnosticOutcome[] = ["sent", "not_due", "outside_region"];
export const isAccepted = (outcome: DiagnosticOutcome) => ACCEPTED.includes(outcome);
const isError = (outcome: DiagnosticOutcome) => outcome === "timeout" || outcome === "unavailable";

/** Diagnostic mode on this tab: the URL parameter switches it, the session remembers it. */
export function readDiagnosticsEnabled(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get(DIAGNOSTICS_PARAM);
    if (param === "1") sessionStorage.setItem(DIAGNOSTICS_KEY, "1");
    if (param === "0") sessionStorage.removeItem(DIAGNOSTICS_KEY);
    return sessionStorage.getItem(DIAGNOSTICS_KEY) === "1";
  } catch {
    return false;
  }
}

/** In-memory log with a stable snapshot for `useSyncExternalStore`. */
export class DiagnosticLog {
  private entries: readonly DiagnosticEntry[] = [];
  private seq = 0;
  private readonly listeners = new Set<() => void>();

  push(entry: Omit<DiagnosticEntry, "seq">): void {
    this.seq += 1;
    const next = [...this.entries, { ...entry, seq: this.seq }];
    this.entries = next.length > LOG_MAX ? next.slice(-LOG_MAX) : next;
    this.listeners.forEach((listener) => listener());
  }

  clear(): void {
    this.entries = [];
    this.listeners.forEach((listener) => listener());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly snapshot = (): readonly DiagnosticEntry[] => this.entries;
}

export type AccuracyBucket = "le10" | "le20" | "le50" | "le100" | "le1000" | "gt1000" | "unknown";

export type DiagnosticSummary = Readonly<{
  fixes: number;
  errors: Readonly<{ timeout: number; unavailable: number }>;
  /** Fixes that count as GPS signal (≤ `maxValidFixAccuracyM`)… */
  signalFixes: number;
  /** …and how many of those were too inaccurate for the path (signal present, location not accurate). */
  signalButInaccurate: number;
  accepted: number;
  sent: number;
  rejected: Readonly<{ low_accuracy: number; jump: number; out_of_order: number }>;
  confirmedJumps: number;
  /** Fastest accuracy-adjusted speed among rejected jumps, m/s. */
  maxJumpSpeedMps: number | null;
  accuracy: Readonly<{ best: number | null; median: number | null; p90: number | null; worst: number | null }>;
  buckets: Readonly<Record<AccuracyBucket, number>>;
  /** Time between consecutive accepted fixes. */
  gaps: Readonly<{ median: number | null; max: number | null; over60s: number }>;
}>;

function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

export function bucketOf(accuracyM: number | null): AccuracyBucket {
  if (accuracyM === null) return "unknown";
  if (accuracyM <= 10) return "le10";
  if (accuracyM <= 20) return "le20";
  if (accuracyM <= 50) return "le50";
  if (accuracyM <= 100) return "le100";
  if (accuracyM <= 1000) return "le1000";
  return "gt1000";
}

export function summarizeDiagnostics(entries: readonly DiagnosticEntry[]): DiagnosticSummary {
  const fixes = entries.filter((entry) => !isError(entry.outcome));
  const accepted = fixes.filter((entry) => isAccepted(entry.outcome));
  const accuracies = fixes.flatMap((entry) => (entry.accuracyM === null ? [] : [entry.accuracyM])).sort((a, b) => a - b);
  const buckets: Record<AccuracyBucket, number> = { le10: 0, le20: 0, le50: 0, le100: 0, le1000: 0, gt1000: 0, unknown: 0 };
  for (const entry of fixes) buckets[bucketOf(entry.accuracyM)] += 1;
  const gaps: number[] = [];
  for (let i = 1; i < accepted.length; i += 1) gaps.push(accepted[i].at - accepted[i - 1].at);
  gaps.sort((a, b) => a - b);
  const jumpSpeeds = fixes.flatMap((entry) => (entry.outcome === "jump" && entry.speedMps !== null ? [entry.speedMps] : []));
  const signalFixes = fixes.filter((entry) => entry.signal);
  return {
    fixes: fixes.length,
    errors: {
      timeout: entries.filter((entry) => entry.outcome === "timeout").length,
      unavailable: entries.filter((entry) => entry.outcome === "unavailable").length,
    },
    signalFixes: signalFixes.length,
    signalButInaccurate: signalFixes.filter((entry) => entry.outcome === "low_accuracy").length,
    accepted: accepted.length,
    sent: fixes.filter((entry) => entry.outcome === "sent").length,
    rejected: {
      low_accuracy: fixes.filter((entry) => entry.outcome === "low_accuracy").length,
      jump: fixes.filter((entry) => entry.outcome === "jump").length,
      out_of_order: fixes.filter((entry) => entry.outcome === "out_of_order").length,
    },
    confirmedJumps: fixes.filter((entry) => entry.confirmedJump).length,
    maxJumpSpeedMps: jumpSpeeds.length ? Math.max(...jumpSpeeds) : null,
    accuracy: {
      best: accuracies[0] ?? null,
      median: quantile(accuracies, 0.5),
      p90: quantile(accuracies, 0.9),
      worst: accuracies.at(-1) ?? null,
    },
    buckets,
    gaps: { median: quantile(gaps, 0.5), max: gaps.at(-1) ?? null, over60s: gaps.filter((gap) => gap > 60_000).length },
  };
}

/** The thresholds in force, shown with the results so a test run records what it was measured against. */
export function diagnosticThresholds() {
  return {
    maxPathAccuracyM: TRACKING_CONFIG.maxPathAccuracyM,
    maxPlausibleSpeedMps: TRACKING_CONFIG.maxPlausibleSpeedMps,
    maxValidFixAccuracyM: TRACKING_CONFIG.maxValidFixAccuracyM,
    reportIntervalMs: TRACKING_CONFIG.reportIntervalMs,
    reportDistanceM: TRACKING_CONFIG.reportDistanceM,
  } as const;
}

/** Localized templates for one duration part; `{n}` is the number (e.g. "{n}h", "{n} س"). */
export type DurationTemplates = Readonly<{ h: string; m: string; s: string }>;

/**
 * Readable duration for the panel: "14h 38m", "2m 15s", "45s", or "1.5s"
 * under 10 s (fix gaps are often a second or two). The CSV keeps raw seconds.
 */
export function formatDuration(ms: number | null, t: DurationTemplates): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  const part = (template: string, n: number | string) => template.replace("{n}", String(n));
  const exact = Math.max(0, ms) / 1000;
  if (exact < 10) return part(t.s, Math.round(exact * 10) / 10);
  const total = Math.round(exact);
  if (total < 60) return part(t.s, total);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes > 0 ? `${part(t.h, hours)} ${part(t.m, minutes)}` : part(t.h, hours);
  return seconds > 0 ? `${part(t.m, minutes)} ${part(t.s, seconds)}` : part(t.m, minutes);
}

const r1 = (value: number | null) => (value === null ? "" : String(Math.round(value * 10) / 10));

/** CSV export (no coordinates) for analysing a test drive. */
export function diagnosticsCsv(entries: readonly DiagnosticEntry[]): string {
  const t = diagnosticThresholds();
  const header = [
    `# thresholds: path accuracy <= ${t.maxPathAccuracyM} m; max speed ${t.maxPlausibleSpeedMps} m/s; signal accuracy <= ${t.maxValidFixAccuracyM} m; send every ${t.reportIntervalMs / 1000} s or ${t.reportDistanceM} m`,
    "seq,time_iso,source,outcome,accuracy_m,signal,reported_speed_mps,distance_from_last_accepted_m,adjusted_speed_mps,gap_from_last_accepted_s,confirmed_jump,fix_age_s",
  ];
  const rows = entries.map((entry) => [
    entry.seq,
    new Date(entry.at).toISOString(),
    entry.source,
    entry.outcome,
    r1(entry.accuracyM),
    entry.signal ? 1 : 0,
    r1(entry.reportedSpeedMps),
    r1(entry.distanceM),
    r1(entry.speedMps),
    entry.gapMs === null ? "" : r1(entry.gapMs / 1000),
    entry.confirmedJump ? 1 : 0,
    entry.fixAgeMs === null ? "" : r1(entry.fixAgeMs / 1000),
  ].join(","));
  return [...header, ...rows].join("\n") + "\n";
}
