"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { fetchSystemHealth } from "@/features/developer/actions";
import { formatBytes, notStarted, readSchedule, type HealthCheck, type HealthStatus, type SystemHealth } from "@/features/developer/health";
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

/** Sizes and other Latin values keep their order inside Arabic and Urdu sentences ("51.5 MB", not "MB 51.5"). */
const ltr = (text: string) => `\u2066${text}\u2069`;
const bytes = (value: number) => ltr(formatBytes(value));

/** A plain name with the technical name under it; the technical name alone when it has no plain name. */
function NamedCell({ name, label }: Readonly<{ name: string; label: string | undefined }>) {
  return label ? <span className="cell-primary"><strong>{label}</strong><small><code>{name}</code></small></span> : <code>{name}</code>;
}

/**
 * Developer system health: an "at a glance" row (overall status, checks
 * needing follow-up, database and file space against the plan), the live
 * checks in groups (needs follow-up, not started, healthy), and the details
 * (largest tables, files, automatic jobs, growth) in tabs, with what is not
 * measured here.
 *
 * Written to be understood without technical knowledge (user request
 * 2026-12-26): every check says its result in a sentence, and one that is not
 * healthy also says what to do. "Not started yet" (its job never ran) is shown
 * apart from "unknown" (could not be verified). Technical names stay as the
 * small second line in the detail tables.
 */
export function SystemHealthPanel({ locale, messages, initial }: Readonly<{ locale: Locale; messages: Messages; initial: SystemHealth }>) {
  const copy = messages.developerPage.health;
  const ui = messages.developerPage.console;
  const [tab, setTab] = useState<DetailTab>("tables");
  const [live, setLive] = useState<SystemHealth>(initial);
  const [cached, setCached] = useState<SystemHealth | null>(null);
  const [pending, startTransition] = useTransition();
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh" });
  const dayOnly = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const timeOnly = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "Asia/Riyadh" });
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

  const refresh = useCallback((fresh = false) => {
    startTransition(async () => {
      const result = await fetchSystemHealth(fresh).catch(() => null);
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

  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  const ago = (hours: number) => hours < 1 ? relative.format(-Math.round(hours * 60), "minute") : hours < 48 ? relative.format(-Math.round(hours), "hour") : relative.format(-Math.round(hours / 24), "day");
  const separator = locale === "ar" || locale === "ur" ? "، " : ", ";
  const jobNames = (names: unknown) => String(names).split(", ").map((name) => copy.jobs[name] ?? ltr(name)).join(separator);

  /** The result of a check, as sentences. */
  function detail(check: HealthCheck): string {
    const v = check.values;
    const hours = typeof v.hoursSinceSuccess === "number" ? v.hoursSinceSuccess : null;
    const due = (on: unknown, waiting: unknown, deleted: unknown) => fill(on ? copy.jobDeleted : copy.jobPreview, { count: number.format(Number((on ? deleted : waiting) ?? 0)) });
    // No successful run: either it never ran, or it ran and failed.
    const noSuccess = check.status === "unknown" ? copy.jobNever : copy.jobFailed;
    switch (check.key) {
      case "database": return check.status === "disconnected" ? fill(copy.checkDisconnected, { error: v.error === null ? null : ltr(String(v.error)) }) : fill(copy.latency, { ms: v.latencyMs === null ? null : number.format(Number(v.latencyMs)) });
      case "databaseSize":
      case "storageSize": return fill(copy.usedOf, { used: bytes(Number(v.used)), limit: bytes(Number(v.limit)), percent: percent(Number(v.used), Number(v.limit)) });
      case "connections": return [fill(copy.connectionsValue, { used: v.used, limit: v.limit }), v.idleInTransaction ? fill(copy.connectionsIdle, { idle: v.idleInTransaction }) : null].filter(Boolean).join(separator);
      case "cronJobs": return [
        v.failing ? fill(copy.cronFailing, { jobs: jobNames(v.failing) }) : null,
        v.notRunYet ? fill(copy.cronNotRun, { count: number.format(String(v.notRunYet).split(", ").length), total: v.jobs }) : null,
      ].filter(Boolean).join(" · ") || (v.jobs ? fill(copy.cronOk, { count: v.jobs }) : copy.statuses.unknown);
      case "delayMonitor": return v.minutesSinceRun === null ? copy.monitorNever : [
        fill(copy.monitorValue, { ago: ago(Number(v.minutesSinceRun) / 60) }),
        v.failures24h ? fill(copy.monitorFailures, { failures: number.format(Number(v.failures24h)), runs: number.format(Number(v.runs24h)) }) : copy.monitorOk,
      ].join(separator);
      case "gpsRetention": return hours !== null ? fill(copy.gpsValue, { ago: ago(hours), days: v.retentionDays }) : fill(copy.gpsNever, { days: v.retentionDays });
      case "fileRetention": return hours === null ? noSuccess : fill(copy.filesValue, { ago: ago(hours), photos: due(v.photosOn, v.photosDue, v.photosDeleted), voice: due(v.voiceOn, v.voiceDue, v.voiceDeleted) });
      case "accountErasure": return hours === null ? noSuccess : fill(copy.erasureValue, { ago: ago(hours), accounts: due(v.on, v.due, v.erased) });
      case "backups": return hours === null ? copy.backupNone : fill(copy.backupValue, { ago: ago(hours), time: v.lastSuccess ? dateTime.format(new Date(String(v.lastSuccess))) : "—" });
      case "staleTrips": return v.count ? fill(copy.staleValue, { count: number.format(Number(v.count)) }) : copy.staleNone;
      case "translation": return check.status === "healthy" ? copy.translationOn : copy.translationOff;
    }
  }

  /** When a job runs, in words and in Saudi time (the schedule itself is UTC). */
  function runsAt(schedule: string) {
    const when = readSchedule(schedule);
    if (when === "everyMinute") return copy.everyMinute;
    if (!when) return <code dir="ltr">{schedule} UTC</code>;
    const at = new Date(live.checkedAt);
    at.setUTCHours(when.hour, when.minute, 0, 0);
    return fill(copy.daily, { time: timeOnly.format(at) });
  }

  const checks = shown ? [...shown.checks].sort((a, b) => SEVERITY[live.metrics ? a.status : "unknown"] - SEVERITY[live.metrics ? b.status : "unknown"]) : [];
  const statusOf = (check: HealthCheck): HealthStatus => (live.metrics ? check.status : "unknown");
  const waiting = (check: HealthCheck) => Boolean(live.metrics) && notStarted(check);
  const label = (check: HealthCheck) => (waiting(check) ? copy.notStarted : check.key === "translation" && live.metrics ? (check.status === "healthy" ? copy.connected : copy.notConnected) : copy.statuses[statusOf(check)]);
  /** What to do; nothing while old data is shown, since the check itself could not be made. */
  const nextStep = (check: HealthCheck) => !live.metrics || check.status === "healthy" ? null : waiting(check) ? copy.start[check.key] ?? null : check.status === "unknown" ? null : copy.fix[check.key];
  // A job that never ran needs nothing now, so it is not in "needs follow-up"; a missing backup does need action.
  const idle = checks.filter((check) => waiting(check) && check.key !== "backups");
  const healthy = checks.filter((check) => statusOf(check) === "healthy");
  const followUp = checks.filter((check) => statusOf(check) !== "healthy" && !idle.includes(check));
  const problems = followUp.filter((check) => statusOf(check) !== "unknown").length;
  // Never "healthy" while something has not run or could not be verified; say which instead of a bare "unknown".
  const overall = live.status !== "unknown" || !live.metrics ? copy.statuses[live.status] : followUp.length > 0 ? copy.followUp : copy.incomplete;
  const storageBytes = metrics ? metrics.storage.reduce((sum, bucket) => sum + bucket.bytes, 0) : null;
  const usage = (used: number | null, limit: number) => used === null ? null : { percent: percent(used, limit), text: fill(ui.glanceUsage, { percent: percent(used, limit), limit: bytes(limit) }), used: bytes(used) };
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
            <span className="metric-note">{checks.length > 0 ? fill(ui.glanceStatusNote, { healthy: number.format(healthy.length), total: number.format(checks.length) }) : null}</span>
            <strong className="metric-value"><span className={`status ${TONE[live.status]}`}>{overall}</span></strong>
          </div>
        </article>
        <article className={`metric${problems > 0 ? " metric-danger" : ""}`}>
          <div className="metric-head"><span>{ui.glanceAttention}</span></div>
          <div className="metric-bottom">
            <span className="metric-note">{checks.length === 0 ? copy.statuses.unknown : idle.length > 0 ? fill(ui.glanceAttentionNote, { waiting: number.format(idle.length) }) : followUp.length === 0 ? ui.glanceAllClear : null}</span>
            <strong className="metric-value">{checks.length > 0 ? number.format(followUp.length) : "—"}</strong>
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

      <Card kind="content" className="developer-health" titleId="developer-health-title" title={ui.checksTitle} description={<>{fill(copy.checkedAt, { time: dateTime.format(new Date(live.checkedAt)) })} · {fill(copy.plan, { plan: copy.plans[live.limits.plan] })}</>} actions={<button type="button" className="btn secondary sm" onClick={() => refresh(true)} disabled={pending} aria-busy={pending || undefined}>{pending ? copy.refreshing : copy.refresh}</button>} aria-labelledby="developer-health-title">{!live.metrics ? (
          <p className="notice tone-danger" role="alert">
            {cached?.metrics ? fill(copy.offline, { time: dateTime.format(new Date(cached.checkedAt)) }) : copy.offlineNone}
          </p>
        ) : null}{([["follow-up", copy.groupFollowUp, followUp], ["idle", copy.groupIdle, idle], ["healthy", copy.groupHealthy, healthy]] as const).map(([key, title, group]) => group.length > 0 ? (
          <section key={key} className="developer-check-group" aria-labelledby={`developer-checks-${key}`}>
            <h3 id={`developer-checks-${key}`}>{title} <span>({number.format(group.length)})</span></h3>
            <ul className="developer-check-grid" aria-describedby="developer-checks-hint">
              {group.map((check) => {
                const next = nextStep(check);
                return (
                  <li key={check.key} className={`developer-check ${TONE[statusOf(check)]}`}>
                    <div className="developer-check-head">
                      <strong>{copy.checks[check.key]}</strong>
                      <span className={`status sm ${TONE[statusOf(check)]}`}>{label(check)}</span>
                    </div>
                    <p>{detail(check)}</p>
                    {next ? <p className="developer-check-next"><b>{copy.nextStep}</b> {next}</p> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null)}{checks.length > 0 ? <p className="field-hint developer-checks-hint" id="developer-checks-hint">{ui.checksDescription}</p> : null}</Card>

      {metrics ? (
        <TabbedCard id="developer-details" className="developer-details" titleId="developer-details-title" title={ui.detailsTitle} description={ui.detailsDescription} aria-labelledby="developer-details-title"
          tabsLabel={ui.detailsTitle} active={tab} onSelect={setTab}
          tabs={[
            { ...tabs[0], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table">
                <thead><tr><th scope="col">{copy.table}</th><th scope="col" className="num">{copy.size}</th><th scope="col" className="num">{copy.rows}</th></tr></thead>
                <tbody>{metrics.tables.map((table) => <tr key={table.name}><th scope="row"><NamedCell name={table.name} label={copy.tables[table.name]} /></th><td className="num">{bytes(table.total_bytes)}</td><td className="num">{number.format(table.estimated_rows)}</td></tr>)}</tbody>
              </table>
            </div>
            ) },
            { ...tabs[1], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table">
                <thead><tr><th scope="col">{copy.bucket}</th><th scope="col" className="num">{copy.objects}</th><th scope="col" className="num">{copy.size}</th></tr></thead>
                <tbody>{metrics.storage.map((bucket) => <tr key={bucket.bucket}><th scope="row"><NamedCell name={bucket.bucket} label={copy.buckets[bucket.bucket]} /></th><td className="num">{number.format(bucket.objects)}</td><td className="num">{bytes(bucket.bytes)}</td></tr>)}</tbody>
              </table>
            </div>
            ) },
            { ...tabs[2], content: (
            <div className="table-scroll developer-table-wrap developer-detail-table" tabIndex={0}>
              <table className="developer-table developer-cron-table">
                <thead><tr><th scope="col">{copy.job}</th><th scope="col">{copy.schedule}</th><th scope="col">{copy.lastRun}</th><th scope="col">{copy.failures}</th></tr></thead>
                <tbody>{metrics.cron_jobs.map((job) => (
                  <tr key={job.jobname}>
                    <th scope="row"><NamedCell name={job.jobname} label={copy.jobs[job.jobname]} /></th>
                    <td>{runsAt(job.schedule)}</td>
                    <td>{job.last_start ? <span className="cell-primary"><span>{dateTime.format(new Date(job.last_start))}</span><small>{job.last_status === "succeeded" ? messages.developerPage.success : job.last_status === "failed" ? messages.developerPage.failure : job.last_status ?? "—"}</small></span> : <span className="cell-muted">{copy.notRun}</span>}</td>
                    <td><span className={`status sm ${job.failures_24h > 0 ? "tone-danger" : job.runs_24h > 0 ? "tone-success" : "tone-neutral"}`}>{job.failures_24h > 0 ? fill(copy.failuresValue, { failures: number.format(job.failures_24h), runs: number.format(job.runs_24h) }) : job.runs_24h > 0 ? fill(copy.runsOk, { runs: number.format(job.runs_24h) }) : copy.runsNone}</span></td>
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
                  <tbody>{metrics.growth.map((day) => <tr key={day.taken_on}><th scope="row">{dayOnly.format(new Date(`${day.taken_on}T00:00:00Z`))}</th><td className="num">{bytes(day.database_bytes)}</td><td className="num">{bytes(day.storage_bytes)}</td></tr>)}</tbody>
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
