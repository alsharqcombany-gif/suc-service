"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { fetchSystemHealth } from "@/features/developer/actions";
import { formatBytes, type HealthCheck, type HealthStatus, type SystemHealth } from "@/features/developer/health";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { TabbedCard } from "@/components/layout/tabs";

const REFRESH_MS = 60_000;
/** Last snapshot seen by this browser, shown (marked as such) when live data cannot be read. */
const CACHE_KEY = "suc.dev-health";

const TONE: Record<HealthStatus, string> = { healthy: "tone-success", warning: "tone-warning", critical: "tone-danger", disconnected: "tone-danger", unknown: "tone-neutral" };
/** Problems first: the order checks are listed in. */
const SEVERITY: Record<HealthStatus, number> = { disconnected: 0, critical: 1, warning: 2, unknown: 3, healthy: 4 };

type DetailTab = "tables" | "buckets" | "cron" | "growth";

function fill(template: string, values: Record<string, string | number | null | undefined>) {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? "—"));
}

function readCache(): SystemHealth | null {
  try {
    return JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? "null") as SystemHealth | null;
  } catch {
    return null;
  }
}

/**
 * Developer system health: an "at a glance" row (overall status, checks
 * needing attention, database and Storage use against the plan), the live
 * checks as compact tiles with problems first (unknown when a check cannot be
 * verified), and the details (largest tables, buckets, scheduled jobs,
 * growth) in tabs, with what is not measured here.
 */
export function SystemHealthPanel({ locale, messages, initial }: Readonly<{ locale: Locale; messages: Messages; initial: SystemHealth }>) {
  const copy = messages.developerPage.health;
  const ui = messages.developerPage.console;
  const [tab, setTab] = useState<DetailTab>("tables");
  const [live, setLive] = useState<SystemHealth>(initial);
  const [cached, setCached] = useState<SystemHealth | null>(null);
  const [pending, startTransition] = useTransition();
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" });
  const number = new Intl.NumberFormat(locale);

  const accept = useCallback((health: SystemHealth) => {
    setLive(health);
    if (health.metrics) {
      try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(health)); } catch { /* storage full or blocked */ }
      setCached(null);
    } else {
      setCached(readCache());
    }
  }, []);

  const refresh = useCallback(() => {
    startTransition(async () => {
      const result = await fetchSystemHealth().catch(() => null);
      if (result?.ok) accept(result.health);
      else {
        // The app server itself could not be reached (or refused): keep the status honest.
        setLive((current) => ({ ...current, status: "disconnected", metrics: null, checks: [], latencyMs: null, error: result ? result.error : "network", checkedAt: new Date().toISOString() }));
        setCached(readCache());
      }
    });
  }, [accept]);

  useEffect(() => {
    // A good server snapshot is remembered; without one, check again (a failure then shows the remembered one).
    if (initial.metrics) {
      try { window.localStorage.setItem(CACHE_KEY, JSON.stringify(initial)); } catch { /* storage full or blocked */ }
    } else {
      refresh();
    }
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [initial, refresh]);

  const shown = live.metrics ? live : cached;
  const metrics = shown?.metrics ?? null;
  const percent = (used: number, limit: number) => Math.round((used / limit) * 100);

  function detail(check: HealthCheck): string {
    const v = check.values;
    switch (check.key) {
      case "database": return check.status === "disconnected" ? fill(copy.checkDisconnected, { error: v.error }) : fill(copy.latency, { ms: v.latencyMs });
      case "databaseSize":
      case "storageSize": return fill(copy.usedOf, { used: formatBytes(Number(v.used)), limit: formatBytes(Number(v.limit)), percent: percent(Number(v.used), Number(v.limit)) });
      case "connections": return fill(copy.connectionsValue, { used: v.used, limit: v.limit, idle: v.idleInTransaction });
      case "cronJobs": return [v.failing ? fill(copy.cronFailing, { jobs: v.failing }) : null, v.notRunYet ? fill(copy.cronNotRun, { jobs: v.notRunYet }) : null].filter(Boolean).join(" · ") || fill(copy.cronOk, { count: v.jobs });
      case "delayMonitor": return fill(copy.monitorValue, { minutes: v.minutesSinceRun, failures: v.failures24h, runs: v.runs24h });
      case "gpsRetention": return v.hoursSinceSuccess === null ? fill(copy.gpsNever, { days: v.retentionDays }) : fill(copy.gpsValue, { hours: v.hoursSinceSuccess, days: v.retentionDays });
      case "fileRetention": {
        const files = (on: unknown, due: unknown, deleted: unknown) => fill(on ? copy.jobDeleted : copy.jobPreview, { count: number.format(Number((on ? deleted : due) ?? 0)) });
        return v.hoursSinceSuccess === null ? copy.jobNever : fill(copy.filesValue, { hours: v.hoursSinceSuccess, photos: files(v.photosOn, v.photosDue, v.photosDeleted), voice: files(v.voiceOn, v.voiceDue, v.voiceDeleted) });
      }
      case "accountErasure": return v.hoursSinceSuccess === null ? copy.jobNever : fill(copy.erasureValue, { hours: v.hoursSinceSuccess, accounts: fill(v.on ? copy.jobDeleted : copy.jobPreview, { count: number.format(Number((v.on ? v.erased : v.due) ?? 0)) }) });
      case "backups": return v.hoursSinceSuccess === null ? copy.backupNone : fill(copy.backupValue, { hours: v.hoursSinceSuccess, time: v.lastSuccess ? dateTime.format(new Date(String(v.lastSuccess))) : "—" });
      case "staleTrips": return fill(copy.staleValue, { count: v.count });
    }
  }

  const checks = shown ? [...shown.checks].sort((a, b) => SEVERITY[live.metrics ? a.status : "unknown"] - SEVERITY[live.metrics ? b.status : "unknown"]) : [];
  const statusOf = (check: HealthCheck): HealthStatus => (live.metrics ? check.status : "unknown");
  const attention = checks.filter((check) => statusOf(check) !== "healthy").length;
  const storageBytes = metrics ? metrics.storage.reduce((sum, bucket) => sum + bucket.bytes, 0) : null;
  const usage = (used: number | null, limit: number) => used === null ? null : { percent: percent(used, limit), text: fill(ui.glanceUsage, { percent: percent(used, limit), limit: formatBytes(limit) }), used: formatBytes(used) };
  const database = usage(metrics?.database_bytes ?? null, live.limits.databaseBytes);
  const storage = usage(storageBytes, live.limits.storageBytes);
  const usageTone = (value: number) => (value >= 90 ? "tone-danger" : value >= 70 ? "tone-warning" : "tone-success");
  const tabs: { key: DetailTab; label: string }[] = [
    { key: "tables", label: copy.tablesTitle },
    { key: "buckets", label: copy.bucketsTitle },
    { key: "cron", label: copy.cronTitle },
    { key: "growth", label: copy.growthTitle },
  ];

  return (
    <>
      {/* At a glance (2026-12-16): the four figures a developer checks first. */}
      <section className="metrics developer-glance" aria-label={ui.glanceLabel}>
        <article className="metric">
          <div className="metric-head"><span>{ui.glanceStatus}</span></div>
          <div className="metric-bottom">
            <span className="metric-note">{fill(ui.glanceStatusNote, { count: number.format(checks.length) })}</span>
            <strong className="metric-value"><span className={`status ${TONE[live.status]}`}>{copy.statuses[live.status]}</span></strong>
          </div>
        </article>
        <article className={`metric${attention > 0 ? " metric-danger" : ""}`}>
          <div className="metric-head"><span>{ui.glanceAttention}</span></div>
          <div className="metric-bottom">
            <span className="metric-note">{attention > 0 ? fill(ui.glanceAttentionNote, { count: number.format(attention), total: number.format(checks.length) }) : ui.glanceAllClear}</span>
            <strong className="metric-value">{number.format(attention)}</strong>
          </div>
        </article>
        {([[ui.glanceDatabase, database], [ui.glanceStorage, storage]] as const).map(([label, value]) => (
          <article className="metric" key={label}>
            <div className="metric-head"><span>{label}</span></div>
            <div className="metric-bottom">
              <span className="metric-note">{value ? value.text : copy.statuses.unknown}</span>
              <strong className="metric-value">{value ? value.used : "—"}</strong>
            </div>
            {value ? <span className={`developer-meter ${usageTone(value.percent)}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value.percent}><i style={{ inlineSize: `${Math.min(100, value.percent)}%` }} /></span> : null}
          </article>
        ))}
      </section>

      <Card className="developer-health" titleId="developer-health-title" title={<>{ui.checksTitle}<span className={`status sm ${TONE[live.status]}`}>{copy.statuses[live.status]}</span></>} description={<>{fill(copy.checkedAt, { time: dateTime.format(new Date(live.checkedAt)) })}· {fill(copy.plan, { plan: live.limits.plan })}</>} actions={<button type="button" className="btn secondary sm" onClick={refresh} disabled={pending} aria-busy={pending || undefined}>{pending ? copy.refreshing : copy.refresh}</button>} aria-labelledby="developer-health-title">{!live.metrics ? (
          <p className="notice tone-danger" role="alert">
            {cached?.metrics ? fill(copy.offline, { time: dateTime.format(new Date(cached.checkedAt)) }) : copy.offlineNone}
          </p>
        ) : null}{checks.length > 0 ? (
          <ul className="developer-check-grid" aria-describedby="developer-checks-hint">
            {checks.map((check) => (
              <li key={check.key} className={`developer-check ${TONE[statusOf(check)]}`}>
                <div className="developer-check-head">
                  <strong>{copy.checks[check.key]}</strong>
                  <span className={`status xs ${TONE[statusOf(check)]}`}>{copy.statuses[statusOf(check)]}</span>
                </div>
                <small>{detail(check)}</small>
              </li>
            ))}
          </ul>
        ) : null}<p className="field-hint developer-checks-hint" id="developer-checks-hint">{ui.checksDescription}</p></Card>

      {metrics ? (
        <TabbedCard id="developer-details" className="developer-details" titleId="developer-details-title" title={ui.detailsTitle} description={ui.detailsDescription} aria-labelledby="developer-details-title"
          tabsLabel={ui.detailsTitle} active={tab} onSelect={setTab}
          tabs={[
            { ...tabs[0], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table">
                <thead><tr><th scope="col">{copy.table}</th><th scope="col" className="num">{copy.size}</th><th scope="col" className="num">{copy.rows}</th></tr></thead>
                <tbody>{metrics.tables.map((table) => <tr key={table.name}><th scope="row"><code>{table.name}</code></th><td className="num">{formatBytes(table.total_bytes)}</td><td className="num">{number.format(table.estimated_rows)}</td></tr>)}</tbody>
              </table>
            </div>
            ) },
            { ...tabs[1], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table">
                <thead><tr><th scope="col">{copy.bucket}</th><th scope="col" className="num">{copy.objects}</th><th scope="col" className="num">{copy.size}</th></tr></thead>
                <tbody>{metrics.storage.map((bucket) => <tr key={bucket.bucket}><th scope="row"><code>{bucket.bucket}</code></th><td className="num">{number.format(bucket.objects)}</td><td className="num">{formatBytes(bucket.bytes)}</td></tr>)}</tbody>
              </table>
            </div>
            ) },
            { ...tabs[2], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table developer-cron-table">
                <thead><tr><th scope="col">{copy.job}</th><th scope="col">{copy.schedule}</th><th scope="col">{copy.lastRun}</th><th scope="col">{copy.failures}</th></tr></thead>
                <tbody>{metrics.cron_jobs.map((job) => (
                  <tr key={job.jobname}>
                    <th scope="row"><code>{job.jobname}</code></th>
                    <td><code dir="ltr">{job.schedule}</code></td>
                    <td>{job.last_start ? <span className="cell-primary"><span>{dateTime.format(new Date(job.last_start))}</span><small>{job.last_status ?? "—"}</small></span> : <span className="cell-muted">{copy.notRun}</span>}</td>
                    <td><span className={`status sm ${job.failures_24h > 0 ? "tone-danger" : "tone-success"}`}>{fill(copy.failuresValue, { failures: job.failures_24h, runs: job.runs_24h })}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            ) },
            { ...tabs[3], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <>
                <table className="developer-table">
                  <thead><tr><th scope="col">{copy.day}</th><th scope="col" className="num">{copy.database}</th><th scope="col" className="num">{copy.storage}</th></tr></thead>
                  <tbody>{metrics.growth.map((day) => <tr key={day.taken_on}><th scope="row">{day.taken_on}</th><td className="num">{formatBytes(day.database_bytes)}</td><td className="num">{formatBytes(day.storage_bytes)}</td></tr>)}</tbody>
                </table>
                {metrics.growth.length < 2 ? <p className="field-hint developer-checks-hint">{copy.growthNone}</p> : null}
              </>
            </div>
            ) },
          ]}
          footer={<dl className="developer-unmeasured" aria-label={ui.otherTitle}>
            <div><dt>{copy.egressTitle}</dt><dd><span className="status xs tone-neutral">{copy.notMeasured}</span> <small>{copy.egressUnavailable}</small></dd></div>
            <div><dt>{copy.apiLatencyTitle}</dt><dd><span className="status xs tone-neutral">{copy.notMeasured}</span> <small>{copy.apiLatencyUnavailable}</small></dd></div>
          </dl>}
        />
      ) : null}
    </>
  );
}
