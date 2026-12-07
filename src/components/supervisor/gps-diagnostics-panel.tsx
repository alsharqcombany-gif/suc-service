"use client";

import { useMemo, useSyncExternalStore } from "react";
import {
  bucketOf,
  diagnosticsCsv,
  diagnosticThresholds,
  formatDuration,
  isAccepted,
  summarizeDiagnostics,
  type AccuracyBucket,
  type DiagnosticEntry,
  type DiagnosticLog,
} from "@/features/tracking/diagnostics";
import type { Messages } from "@/i18n/types";

/**
 * GPS diagnostic panel (`?gps-diagnostics=1`): what the device's GPS reports
 * and what the track filter did with each fix, for real-world road tests.
 * Shows only this device's own log; nothing here is uploaded.
 */

type Copy = Messages["gpsDiagnostics"];

const EMPTY: readonly DiagnosticEntry[] = [];
const RECENT = 40;
const BUCKETS: readonly AccuracyBucket[] = ["le10", "le20", "le50", "le100", "le1000", "gt1000", "unknown"];
const BUCKET_LABEL: Record<Exclude<AccuracyBucket, "unknown">, string> = {
  le10: "≤ 10", le20: "≤ 20", le50: "≤ 50", le100: "≤ 100", le1000: "≤ 1000", gt1000: "> 1000",
};

const fmt = (value: number | null, digits = 0) => (value === null ? "—" : value.toFixed(digits));
const kmh = (mps: number | null) => (mps === null ? null : mps * 3.6);

export function GpsDiagnosticsPanel({ log, copy }: Readonly<{ log: DiagnosticLog; copy: Copy }>) {
  const entries = useSyncExternalStore(log.subscribe, log.snapshot, () => EMPTY);
  const summary = useMemo(() => summarizeDiagnostics(entries), [entries]);
  const thresholds = diagnosticThresholds();
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(typeof document === "undefined" ? undefined : document.documentElement.lang || undefined, { timeStyle: "medium" }), []);
  const recent = entries.slice(-RECENT).reverse();
  const u = copy.units;
  const m = copy.metrics;

  const exportCsv = () => {
    const blob = new Blob([diagnosticsCsv(entries)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `gps-diagnostics-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const rows: [string, string][] = [
    [m.fixes, String(summary.fixes)],
    [m.signalFixes, String(summary.signalFixes)],
    [m.signalButInaccurate, String(summary.signalButInaccurate)],
    [m.accepted, String(summary.accepted)],
    [m.sent, String(summary.sent)],
    [m.rejectedAccuracy, String(summary.rejected.low_accuracy)],
    [m.rejectedJump, String(summary.rejected.jump)],
    [m.rejectedOrder, String(summary.rejected.out_of_order)],
    [m.confirmedJumps, String(summary.confirmedJumps)],
    [m.maxJumpSpeed, `${fmt(kmh(summary.maxJumpSpeedMps))} ${u.kmh}`],
    [m.timeouts, String(summary.errors.timeout)],
    [m.unavailable, String(summary.errors.unavailable)],
    [m.accuracyBest, `${fmt(summary.accuracy.best, 1)} ${u.m}`],
    [m.accuracyMedian, `${fmt(summary.accuracy.median, 1)} ${u.m}`],
    [m.accuracyP90, `${fmt(summary.accuracy.p90, 1)} ${u.m}`],
    [m.accuracyWorst, `${fmt(summary.accuracy.worst, 1)} ${u.m}`],
    [m.gapMedian, formatDuration(summary.gaps.median, copy.duration)],
    [m.gapMax, formatDuration(summary.gaps.max, copy.duration)],
    [m.gapsOver60, String(summary.gaps.over60s)],
  ];

  return (
    <details className="gps-diagnostics" open>
      <summary>{copy.title} · {summary.fixes}</summary>
      <p className="gps-diagnostics-note">{copy.privacyNote}</p>

      <h3>{copy.thresholdsTitle}</h3>
      <dl className="gps-diagnostics-grid">
        <dt>{copy.thresholds.pathAccuracy}</dt><dd>{thresholds.maxPathAccuracyM} {u.m}</dd>
        <dt>{copy.thresholds.maxSpeed}</dt><dd>{fmt(kmh(thresholds.maxPlausibleSpeedMps))} {u.kmh}</dd>
        <dt>{copy.thresholds.signalAccuracy}</dt><dd>{thresholds.maxValidFixAccuracyM} {u.m}</dd>
        <dt>{copy.thresholds.sendEvery}</dt><dd>{thresholds.reportIntervalMs / 1000} {u.s} / {thresholds.reportDistanceM} {u.m}</dd>
      </dl>

      <h3>{copy.summaryTitle}</h3>
      <dl className="gps-diagnostics-grid">
        {rows.map(([label, value]) => (<div key={label} className="gps-diagnostics-row"><dt>{label}</dt><dd>{value}</dd></div>))}
      </dl>

      <h3>{copy.bucketsTitle} ({u.m})</h3>
      <dl className="gps-diagnostics-grid">
        {BUCKETS.map((bucket) => (
          <div key={bucket} className="gps-diagnostics-row">
            <dt>{bucket === "unknown" ? copy.bucketUnknown : <bdi>{BUCKET_LABEL[bucket]}</bdi>}</dt>
            <dd>{summary.buckets[bucket]}</dd>
          </div>
        ))}
      </dl>

      <div className="gps-diagnostics-actions">
        <button className="btn secondary sm" type="button" onClick={exportCsv} disabled={entries.length === 0}>{copy.exportCsv}</button>
        <button className="btn secondary sm" type="button" onClick={() => log.clear()} disabled={entries.length === 0}>{copy.clear}</button>
      </div>

      <h3>{copy.recentTitle}</h3>
      {recent.length === 0 ? <p className="gps-diagnostics-note">{copy.empty}</p> : (
        <div className="gps-diagnostics-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{copy.columns.time}</th>
                <th scope="col">{copy.columns.source}</th>
                <th scope="col">{copy.columns.outcome}</th>
                <th scope="col">{copy.columns.accuracy}</th>
                <th scope="col">{copy.columns.distance}</th>
                <th scope="col">{copy.columns.speed}</th>
                <th scope="col">{copy.columns.gap}</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((entry) => (
                <tr key={entry.seq} data-outcome={isAccepted(entry.outcome) ? "accepted" : "rejected"} data-accuracy={bucketOf(entry.accuracyM)}>
                  <td>{timeFormat.format(entry.at)}</td>
                  <td>{copy.sources[entry.source]}</td>
                  <td>{copy.outcomes[entry.outcome]}{entry.confirmedJump ? ` · ${copy.confirmed}` : ""}</td>
                  <td>{fmt(entry.accuracyM, 1)}</td>
                  <td>{fmt(entry.distanceM)}</td>
                  <td>{fmt(kmh(entry.speedMps))}</td>
                  <td>{formatDuration(entry.gapMs, copy.duration)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
