"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { fetchSystemHealth } from "@/features/developer/actions";
import { CHECK_ORDER, formatBytes, measureOf, notStarted, severeLevel, type HealthCheck, type HealthCheckKey, type HealthMeasure, type HealthStatus, type SystemHealth, type SystemState } from "@/features/developer/health";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { CheckIcon, HealthMeter, type HealthTone } from "./health-charts";

const REFRESH_MS = 60_000;
/** Last snapshot seen by this browser, shown (marked as such) when live data cannot be read. */
const CACHE_KEY = "suc.dev-health";

const TONE: Record<HealthStatus, HealthTone> = { healthy: "tone-success", warning: "tone-warning", critical: "tone-danger", disconnected: "tone-danger", unknown: "tone-neutral" };
const STATE_TONE: Record<SystemState, HealthTone> = { stable: "tone-success", atRisk: "tone-warning", collapsed: "tone-danger", unknown: "tone-neutral", disconnected: "tone-neutral" };

/**
 * Never listed in the health card (user request 2026-12-28): automatic jobs, trips not ended and the location clean-up.
 * They are still checked, and a problem in one is counted and named in the row at the top.
 */
const NAMED_ONLY: ReadonlySet<HealthCheckKey> = new Set(["cronJobs", "staleTrips", "gpsRetention"]);

/**
 * Not listed either (same day): Google Translation while it is not connected, and the two deletion jobs until their
 * first run. A deletion job that has run and then stops is listed like any other check.
 */
function unlisted(check: HealthCheck): boolean {
  if (NAMED_ONLY.has(check.key)) return true;
  if (check.key === "translation") return check.status !== "healthy";
  return (check.key === "fileRetention" || check.key === "accountErasure") && notStarted(check);
}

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

/**
 * Developer system health: an "at a glance" row (the state of the system,
 * checks needing follow-up, processor and memory) and the live checks as charts:
 * red ones first, then the most important, with what to do about a problem. The table of
 * largest tables, files, jobs and growth was removed (user request 2026-12-28).
 *
 * Written to be understood without technical knowledge (user request
 * 2026-12-26): every check says its result, and one that is not healthy also
 * says what to do. "Not started yet" (its job never ran) is shown apart from
 * "unknown" (could not be verified). Since 2026-12-28 a check is a chart with
 * one large figure (health-charts.tsx), not a sentence in a box.
 */
export function SystemHealthPanel({ locale, messages, initial }: Readonly<{ locale: Locale; messages: Messages; initial: SystemHealth }>) {
  const copy = messages.developerPage.health;
  const ui = messages.developerPage.console;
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

  const refresh = useCallback((fresh = false) => {
    startTransition(async () => {
      const result = await fetchSystemHealth(fresh).catch(() => null);
      if (result?.ok) accept(result.health);
      else {
        // The app server itself could not be reached (or refused): keep the status honest.
        setLive((current) => ({ ...current, state: "disconnected", metrics: null, checks: [], latencyMs: null, error: result ? result.error : "network", checkedAt: new Date().toISOString() }));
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

  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  const thisMinute = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "minute");
  const ago = (hours: number) => hours * 60 < 0.5 ? thisMinute : hours < 1 ? relative.format(-Math.round(hours * 60), "minute") : hours < 48 ? relative.format(-Math.round(hours), "hour") : relative.format(-Math.round(hours / 24), "day");
  const separator = locale === "ar" || locale === "ur" ? "، " : ", ";

  /** The result of a check, as sentences. */
  function detail(check: HealthCheck): string {
    const v = check.values;
    const hours = typeof v.hoursSinceSuccess === "number" ? v.hoursSinceSuccess : null;
    const due = (on: unknown, waiting: unknown, deleted: unknown) => fill(on ? copy.jobDeleted : copy.jobPreview, { count: number.format(Number((on ? deleted : waiting) ?? 0)) });
    // No successful run: either it never ran, or it ran and failed.
    const noSuccess = check.status === "unknown" ? copy.jobNever : copy.jobFailed;
    switch (check.key) {
      case "database": return check.status === "disconnected" ? fill(copy.checkDisconnected, { error: v.error === null ? null : ltr(String(v.error)) }) : fill(copy.latency, { ms: v.latencyMs === null ? null : number.format(Number(v.latencyMs)) });
      case "cpu":
      case "memory":
      case "disk": return copy.hostUnreadable;
      case "databaseSize":
      case "storageSize": return fill(copy.usedOf, { used: bytes(Number(v.used)), limit: bytes(Number(v.limit)), percent: Math.round((Number(v.used) / Number(v.limit)) * 100) });
      case "connections": return [fill(copy.connectionsValue, { used: v.used, limit: v.limit }), v.idleInTransaction ? fill(copy.connectionsIdle, { idle: v.idleInTransaction }) : null].filter(Boolean).join(separator);
      case "delayMonitor": return v.minutesSinceRun === null ? copy.monitorNever : [
        fill(copy.monitorValue, { ago: ago(Number(v.minutesSinceRun) / 60) }),
        v.failures24h ? fill(copy.monitorFailures, { failures: number.format(Number(v.failures24h)), runs: number.format(Number(v.runs24h)) }) : copy.monitorOk,
      ].join(separator);
      case "fileRetention": return hours === null ? noSuccess : fill(copy.filesValue, { ago: ago(hours), photos: due(v.photosOn, v.photosDue, v.photosDeleted), voice: due(v.voiceOn, v.voiceDue, v.voiceDeleted) });
      case "accountErasure": return hours === null ? noSuccess : fill(copy.erasureValue, { ago: ago(hours), accounts: due(v.on, v.due, v.erased) });
      case "backups": return hours === null ? copy.backupNone : fill(copy.backupValue, { ago: ago(hours), time: v.lastSuccess ? dateTime.format(new Date(String(v.lastSuccess))) : "—" });
      case "translation": return check.status === "healthy" ? copy.translationOn : copy.translationOff;
      default: return "";
    }
  }

  /** An amount or a limit in its own unit ("500 MB", "48 hours"); short response times in seconds, which are easier to picture. */
  function amount(value: number, unit: HealthMeasure["unit"]) {
    if (unit === "bytes") return bytes(value);
    if (unit === "count") return number.format(value);
    if (unit === "percent") return new Intl.NumberFormat(locale, { style: "percent" }).format(value / 100);
    const [size, name] = unit === "milliseconds" ? [value / 1000, "second"] : [value, unit === "minutes" ? "minute" : "hour"];
    return new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "long", maximumFractionDigits: unit !== "milliseconds" ? 0 : size < 0.1 ? 2 : 1 }).format(size);
  }

  /** The large figure of a chart: share of the space, or time since the last run. */
  function figure(check: HealthCheck): string {
    const measure = measureOf(check);
    switch (check.key) {
      case "translation": return check.status === "healthy" ? copy.connected : copy.notConnected;
      default:
        if (!measure) return "—";
        if (measure.unit === "milliseconds") return amount(measure.used, measure.unit);
        if (measure.unit === "minutes" || measure.unit === "hours") return ago(measure.unit === "minutes" ? measure.used / 60 : measure.used);
        return new Intl.NumberFormat(locale, { style: "percent" }).format(measure.used / measure.limit);
    }
  }

  /** The line under a chart: what its figure is. */
  function caption(check: HealthCheck): string {
    const v = check.values;
    const measure = measureOf(check);
    const template = copy.tile[check.key];
    if (!template || !measure) return detail(check);
    const due = (on: unknown, waiting: unknown, deleted: unknown) => fill(on ? copy.jobDeleted : copy.jobPreview, { count: number.format(Number((on ? deleted : waiting) ?? 0)) });
    return fill(template, {
      used: amount(measure.used, measure.unit),
      cores: v.cores,
      result: v.failures24h ? fill(copy.monitorFailures, { failures: number.format(Number(v.failures24h)), runs: number.format(Number(v.runs24h)) }) : copy.monitorOk,
      photos: due(v.photosOn, v.photosDue, v.photosDeleted),
      voice: due(v.voiceOn, v.voiceDue, v.voiceDeleted),
      accounts: due(v.on, v.due, v.erased),
      time: v.lastSuccess ? dateTime.format(new Date(String(v.lastSuccess))) : null,
    });
  }

  /** The picture of a check: a meter against its limit. Null when it has none. */
  function chart(check: HealthCheck) {
    const tone = TONE[statusOf(check)];
    const measure = measureOf(check);
    return measure ? <HealthMeter measure={measure} tone={tone} label={copy.checks[check.key]} valueText={`${caption(check)} · ${limitText(measure)}`} /> : null;
  }
  const limitText = (measure: HealthMeasure) => fill(copy.limitAt, { limit: amount(measure.limit, measure.unit) });

  // Red first, then by importance: a small yellow problem never comes before the processor or the disk.
  const red = (check: HealthCheck) => (live.metrics && (check.status === "critical" || check.status === "disconnected") ? 0 : 1);
  const checks = shown ? [...shown.checks].sort((a, b) => red(a) - red(b) || CHECK_ORDER.indexOf(a.key) - CHECK_ORDER.indexOf(b.key)) : [];
  const statusOf = (check: HealthCheck): HealthStatus => (live.metrics ? check.status : "unknown");
  const waiting = (check: HealthCheck) => Boolean(live.metrics) && notStarted(check);
  const label = (check: HealthCheck) => (waiting(check) ? copy.notStarted : check.key === "translation" && live.metrics ? (check.status === "healthy" ? copy.connected : copy.notConnected) : copy.statuses[statusOf(check)]);
  /** What to do; nothing while old data is shown, since the check itself could not be made. */
  const nextStep = (check: HealthCheck) => !live.metrics || check.status === "healthy" ? null : waiting(check) ? copy.start[check.key] ?? null : check.status === "unknown" ? null : copy.fix[check.key] ?? null;
  // A job that never ran needs nothing now, so it is not in "needs follow-up"; a missing backup does need action.
  const idle = checks.filter((check) => waiting(check) && check.key !== "backups");
  const healthy = checks.filter((check) => statusOf(check) === "healthy");
  const followUp = checks.filter((check) => statusOf(check) !== "healthy" && !idle.includes(check));
  const charts = checks.filter((check) => !unlisted(check));
  // A counted check that the card does not list is named beside the count, so the number is never unexplained.
  const unseen = live.metrics ? followUp.filter(unlisted).map((check) => copy.checks[check.key]).join(separator) : "";
  const attentionNote = [unseen && followUp.some((check) => !unlisted(check)) ? fill(ui.glanceAttentionIncluding, { names: unseen }) : unseen, idle.length > 0 ? fill(ui.glanceAttentionNote, { waiting: number.format(idle.length) }) : null].filter(Boolean).join(" · ");
  // Not stable: name what makes it so.
  const causes = live.metrics ? checks.filter((check) => severeLevel(check) === (live.state === "collapsed" ? "vital" : live.state === "atRisk" ? "important" : null) && severeLevel(check)) : [];
  const stateNote = causes.length > 0 ? fill(copy.stateCause, { names: causes.map((check) => copy.checks[check.key]).join(separator) }) : checks.length > 0 ? fill(ui.glanceStatusNote, { healthy: number.format(healthy.length), total: number.format(checks.length) }) : null;
  // The two that show an overload first; everything else is in the card below.
  const vitals = (["cpu", "memory"] as const).map((key) => ({ key, check: checks.find((check) => check.key === key) }));
  return (
    <>
      {/* At a glance (2026-12-16): the four figures a developer checks first. */}
      <section className="metrics developer-glance" aria-label={ui.glanceLabel}>
        <article className="metric">
          <div className="metric-head"><span>{ui.glanceStatus}</span></div>
          <div className="metric-bottom">
            <span className="metric-note">{stateNote}</span>
            <strong className="metric-value"><span className={`status ${STATE_TONE[live.state]}`}>{copy.states[live.state]}</span></strong>
          </div>
        </article>
        <article className="metric">
          <div className="metric-head"><span>{ui.glanceAttention}</span></div>
          <div className="metric-bottom">
            <span className="metric-note">{checks.length === 0 ? copy.statuses.unknown : attentionNote || (followUp.length === 0 ? ui.glanceAllClear : null)}</span>
            <strong className="metric-value">{checks.length > 0 ? number.format(followUp.length) : "—"}</strong>
          </div>
        </article>
        {vitals.map(({ key, check }) => {
          const measure = check ? measureOf(check) : null;
          return (
            <article className="metric" key={key}>
              <div className="metric-head"><span>{copy.checks[key]}</span></div>
              <div className="metric-bottom">
                <span className="metric-note">{check && measure ? caption(check) : copy.statuses.unknown}</span>
                <strong className="metric-value">{check && measure ? figure(check) : "—"}</strong>
              </div>
              {check ? chart(check) : null}
            </article>
          );
        })}
      </section>

      <Card kind="content" className="developer-health" titleId="developer-health-title" title={ui.checksTitle} description={<>{fill(copy.checkedAt, { time: dateTime.format(new Date(live.checkedAt)) })} · {fill(copy.plan, { plan: copy.plans[live.limits.plan] })}{live.planSource === "supabase" ? null : <> ({copy.planNotes[live.planSource]})</>}</>} actions={<button type="button" className="btn secondary sm" onClick={() => refresh(true)} disabled={pending} aria-busy={pending || undefined}>{pending ? copy.refreshing : copy.refresh}</button>} aria-labelledby="developer-health-title">{!live.metrics ? (
          <p className="notice tone-danger" role="alert">
            {cached?.metrics ? fill(copy.offline, { time: dateTime.format(new Date(cached.checkedAt)) }) : copy.offlineNone}
          </p>
        ) : null}
        {charts.length > 0 ? (
          <>
            <ul className="developer-check-grid">
              {charts.map((check) => {
                const measure = measureOf(check);
                const next = nextStep(check);
                const tone = TONE[statusOf(check)];
                const well = statusOf(check) === "healthy";
                return (
                  <li key={check.key} className={`developer-check ${tone}${well ? "" : " is-flagged"}`}>
                    <div className="developer-check-head"><CheckIcon check={check.key} tone={tone} /><strong>{copy.checks[check.key]}</strong>{well ? null : <span className={`status sm ${tone}`}>{label(check)}</span>}</div>
                    <p className="developer-check-figure">{figure(check)}</p>
                    {chart(check)}
                    <p className="developer-gauge-scale"><span>{caption(check)}</span>{measure ? <span>{limitText(measure)}</span> : null}</p>
                    {next ? <p className="developer-check-next"><b>{copy.nextStep}</b> {next}</p> : null}
                  </li>
                );
              })}
            </ul>
            {charts.some((check) => statusOf(check) === "unknown") ? <p className="field-hint developer-checks-hint">{ui.checksDescription}</p> : null}
          </>
        ) : null}</Card>

    </>
  );
}
