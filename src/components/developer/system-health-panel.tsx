"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { fetchSystemHealth } from "@/features/developer/actions";
import { formatBytes, type HealthCheck, type HealthStatus, type SystemHealth } from "@/features/developer/health";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const REFRESH_MS = 60_000;
/** Last snapshot seen by this browser, shown (marked as such) when live data cannot be read. */
const CACHE_KEY = "suc.dev-health";

const TONE: Record<HealthStatus, string> = { healthy: "tone-success", warning: "tone-warning", critical: "tone-danger", disconnected: "tone-danger", unknown: "tone-neutral" };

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
 * Developer system health: live checks with honest statuses (unknown when a
 * check cannot be verified), database and Storage use against the plan, the
 * largest tables, scheduled jobs, growth, and what is not measured here.
 */
export function SystemHealthPanel({ locale, messages, initial }: Readonly<{ locale: Locale; messages: Messages; initial: SystemHealth }>) {
  const copy = messages.developerPage.health;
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
      case "backups": return v.hoursSinceSuccess === null ? copy.backupNone : fill(copy.backupValue, { hours: v.hoursSinceSuccess, time: v.lastSuccess ? dateTime.format(new Date(String(v.lastSuccess))) : "—" });
      case "staleTrips": return fill(copy.staleValue, { count: v.count });
    }
  }

  return (
    <section className="panel span-all developer-health" aria-labelledby="developer-health-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="developer-health-title">{copy.title} <span className={`status sm ${TONE[live.status]}`}>{copy.statuses[live.status]}</span></h2>
          <p>{fill(copy.checkedAt, { time: dateTime.format(new Date(live.checkedAt)) })} · {fill(copy.plan, { plan: live.limits.plan })}</p>
        </div>
        <button type="button" className="btn secondary sm" onClick={refresh} disabled={pending}>{pending ? copy.refreshing : copy.refresh}</button>
      </header>

      {!live.metrics ? (
        <p className="notice tone-danger" role="alert">
          {cached?.metrics ? fill(copy.offline, { time: dateTime.format(new Date(cached.checkedAt)) }) : copy.offlineNone}
        </p>
      ) : null}

      {shown && shown.checks.length > 0 ? (
        <ul className="admin-escalation-list developer-health-checks">
          {shown.checks.map((check) => (
            <li key={check.key}>
              <div>
                <strong>{copy.checks[check.key]}</strong>
                <small>{detail(check)}</small>
              </div>
              <span className={`status sm ${TONE[live.metrics ? check.status : "unknown"]}`}>{copy.statuses[live.metrics ? check.status : "unknown"]}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {metrics ? (
        <div className="content-grid developer-overview-grid">
          <div className="table-scroll developer-table-wrap">
            <table className="developer-table">
              <caption>{copy.tablesTitle}</caption>
              <thead><tr><th scope="col">{copy.table}</th><th scope="col">{copy.size}</th><th scope="col">{copy.rows}</th></tr></thead>
              <tbody>{metrics.tables.map((table) => <tr key={table.name}><th scope="row"><code>{table.name}</code></th><td>{formatBytes(table.total_bytes)}</td><td>{number.format(table.estimated_rows)}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="table-scroll developer-table-wrap">
            <table className="developer-table">
              <caption>{copy.bucketsTitle}</caption>
              <thead><tr><th scope="col">{copy.bucket}</th><th scope="col">{copy.objects}</th><th scope="col">{copy.size}</th></tr></thead>
              <tbody>{metrics.storage.map((bucket) => <tr key={bucket.bucket}><th scope="row"><code>{bucket.bucket}</code></th><td>{number.format(bucket.objects)}</td><td>{formatBytes(bucket.bytes)}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="table-scroll developer-table-wrap">
            <table className="developer-table">
              <caption>{copy.cronTitle}</caption>
              <thead><tr><th scope="col">{copy.job}</th><th scope="col">{copy.schedule}</th><th scope="col">{copy.lastRun}</th><th scope="col">{copy.failures}</th></tr></thead>
              <tbody>{metrics.cron_jobs.map((job) => (
                <tr key={job.jobname}>
                  <th scope="row"><code>{job.jobname}</code></th>
                  <td><code>{job.schedule}</code></td>
                  <td>{job.last_start ? `${dateTime.format(new Date(job.last_start))} · ${job.last_status ?? "—"}` : copy.notRun}</td>
                  <td>{fill(copy.failuresValue, { failures: job.failures_24h, runs: job.runs_24h })}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="table-scroll developer-table-wrap">
            <table className="developer-table">
              <caption>{copy.growthTitle}</caption>
              <thead><tr><th scope="col">{copy.day}</th><th scope="col">{copy.database}</th><th scope="col">{copy.storage}</th></tr></thead>
              <tbody>{metrics.growth.map((day) => <tr key={day.taken_on}><th scope="row">{day.taken_on}</th><td>{formatBytes(day.database_bytes)}</td><td>{formatBytes(day.storage_bytes)}</td></tr>)}</tbody>
            </table>
            {metrics.growth.length < 2 ? <p className="hint">{copy.growthNone}</p> : null}
          </div>
        </div>
      ) : null}

      <dl className="developer-system-grid">
        <div className="developer-system-item"><dt>{copy.egressTitle}</dt><dd><span className="status sm tone-neutral">{copy.notMeasured}</span> <small>{copy.egressUnavailable}</small></dd></div>
        <div className="developer-system-item"><dt>{copy.apiLatencyTitle}</dt><dd><span className="status sm tone-neutral">{copy.notMeasured}</span> <small>{copy.apiLatencyUnavailable}</small></dd></div>
      </dl>
    </section>
  );
}
