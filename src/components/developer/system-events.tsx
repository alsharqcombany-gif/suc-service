import Link from "next/link";
import type { ReactNode } from "react";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { FocusRow } from "@/components/layout/focus-target";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { ProgressiveList, REGISTER_PAGE_SIZE } from "@/components/layout/load-more";
import { eventHref, type ReportedCheck, type SystemEvent, type SystemEventKind } from "@/features/developer/events";
import type { SystemEventsPage } from "@/features/developer/events-server";
import { formatBytes, measureOf, type HealthMeasure } from "@/features/developer/health";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { CheckIcon, ToneIcon, type HealthTone } from "./health-charts";
import { SystemEventsReader } from "./system-events-reader";

type Common = Readonly<{ locale: Locale; messages: Messages }>;

const ICONS: Record<Exclude<SystemEventKind, "check">, ReactNode> = {
  page_error: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M12 12v3M12 17.5h.01" /></>,
  sign_in_blocked: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2" /></>,
  stopped: <><path d="M12 3v9" /><path d="M6.5 6.5a8 8 0 1 0 11 0" /></>,
  restarted: <><path d="M20 12a8 8 0 1 1-2.4-5.7L20 8.5" /><path d="M20 4v4.5h-4.5" /></>,
  jobs_paused: <><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></>,
};

/** Latin values keep their order inside Arabic and Urdu sentences. */
const ltr = (text: string) => `\u2066${text}\u2069`;

/** How long, in one unit ("3 hours", "2 days"); at least a minute. */
function duration(from: string, to: string, locale: Locale): string {
  const minutes = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
  const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
}

function amount(value: number, unit: HealthMeasure["unit"], locale: Locale): string {
  if (unit === "bytes") return ltr(formatBytes(value));
  if (unit === "percent") return new Intl.NumberFormat(locale, { style: "percent" }).format(value / 100);
  if (unit === "milliseconds") return new Intl.NumberFormat(locale, { style: "unit", unit: "second", unitDisplay: "long", maximumFractionDigits: 1 }).format(value / 1000);
  return new Intl.NumberFormat(locale).format(value);
}

/** What happened, its figures and what to do, in words. */
function words(event: SystemEvent, { locale, messages }: Common): { title: string; body: string | null; fix: string | null } {
  const copy = messages.developerPage.events;
  const { fix } = messages.developerPage.health;
  if (event.kind !== "check") {
    const digest = typeof event.details.digest === "string" ? ltr(event.details.digest) : null;
    return {
      title: copy.kinds[event.kind].title,
      body: [fill(copy.kinds[event.kind].body, { count: new Intl.NumberFormat(locale).format(Number(event.details.attempts ?? 1)) }), event.kind === "page_error" ? fill(copy.route, { route: ltr(event.subject) }) : null].filter(Boolean).join(" "),
      // Without a code there is nothing to search for.
      fix: event.kind === "restarted" || (event.kind === "page_error" && !digest) ? null : fill(copy.fix[event.kind], { digest: digest ?? "" }),
    };
  }
  const key = event.subject as ReportedCheck;
  const { details } = event;
  const measure = measureOf({ key, status: "warning", values: details });
  const body = key === "backups"
    ? typeof details.lastSuccess === "string" ? fill(copy.lastBackup, { time: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE }).format(new Date(details.lastSuccess)) }) : messages.developerPage.health.backupNone
    : key === "cronJobs" ? (typeof details.failing === "string" ? fill(copy.jobs, { names: ltr(details.failing) }) : null)
      : measure && measure.unit !== "minutes" && measure.unit !== "hours" ? fill(measure.unit === "milliseconds" ? copy.response : measure.unit === "percent" ? copy.reached : copy.used, { used: amount(measure.used, measure.unit, locale), limit: amount(measure.limit, measure.unit, locale) })
        : null;
  return { title: copy.checks[key], body, fix: key === "cronJobs" || key === "gpsRetention" ? copy.fix[key] : fix[key] ?? null };
}

function EventRow({ event, locale, messages }: Common & Readonly<{ event: SystemEvent }>) {
  const copy = messages.developerPage.events;
  const { title, body, fix } = words(event, { locale, messages });
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });
  const over = event.resolvedAt !== null;
  // What is over is no longer a warning, so only its word says how serious it was.
  const tone: HealthTone = over ? "tone-neutral" : event.level === "critical" ? "tone-danger" : "tone-warning";
  const moment = event.kind === "restarted";
  const href = over ? null : eventHref(event);
  return (
    <FocusRow as="article" param="event" id={String(event.id)} className={`system-event ${tone}${over ? "" : " is-open"}`}>
      {event.kind === "check" ? <CheckIcon check={event.subject as ReportedCheck} tone={tone} /> : <ToneIcon tone={tone}>{ICONS[event.kind]}</ToneIcon>}
      <div className="system-event-copy">
        <p className="system-event-title">
          <strong>{title}</strong>
          {event.isNew ? <span className="status xs tone-info">{copy.isNew}</span> : null}
          <span className={`status xs ${tone}`}>{copy.levels[event.level]}{over && !moment ? ` · ${copy.solved}` : null}</span>
        </p>
        {body ? <p>{body}</p> : null}
        {fix && !over ? <p className="system-event-next"><b>{messages.developerPage.health.nextStep}</b> {fix}</p> : null}
        <p className="system-event-meta">
          <time dateTime={event.openedAt}>{fill(moment ? copy.at : copy.since, { time: time.format(new Date(event.openedAt)) })}</time>
          {event.resolvedAt && !moment ? <span>{fill(copy.lasted, { duration: duration(event.openedAt, event.resolvedAt, locale) })}</span> : null}
          {event.times > 1 ? <span>{fill(copy.repeated, { count: new Intl.NumberFormat(locale).format(event.times) })}</span> : null}
          {href ? <Link className="text-link" href={href}>{copy.show}</Link> : null}
        </p>
      </div>
    </FocusRow>
  );
}

/** The Developer's Notifications page: problems open now first, then what happened before. Null: they could not be read. */
export function DeveloperEvents({ locale, messages, events }: Common & Readonly<{ events: SystemEventsPage | null }>) {
  const copy = messages.developerPage.events;
  const rows = (list: readonly SystemEvent[]) => list.map((event) => <EventRow key={event.id} event={event} locale={locale} messages={messages} />);
  const checked = events?.checkedAt ? fill(copy.lastCheck, { time: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE }).format(new Date(events.checkedAt)) }) : copy.neverChecked;
  return <>
    <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />
    <SystemEventsReader through={events?.through ?? null} />
    {!events ? <p className="notice tone-danger" role="alert">{copy.unavailable}</p> : <>
      <Card kind="page" className="system-events" titleId="system-events-open" title={copy.openTitle} description={events.open.length > 0 ? `${copy.openDescription} · ${checked}` : checked} aria-labelledby="system-events-open">
        {events.open.length > 0
          ? <div className="system-event-list">{rows(events.open)}</div>
          : <div className="empty-state centered developer-empty"><strong>{copy.openEmpty}</strong><p>{copy.openEmptyNote}</p></div>}
      </Card>
      <Card kind="page" className="system-events" titleId="system-events-past" title={copy.pastTitle} description={copy.pastDescription} aria-labelledby="system-events-past">
        {events.past.length > 0
          ? <ProgressiveList className="system-event-list" id="system-events-past-list" pageSize={REGISTER_PAGE_SIZE} locale={locale} messages={messages}>{rows(events.past)}</ProgressiveList>
          : <div className="empty-state centered developer-empty"><strong>{copy.pastEmpty}</strong></div>}
      </Card>
    </>}
  </>;
}
