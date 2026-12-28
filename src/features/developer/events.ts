/**
 * The Developer's notifications (user request 2026-12-28): problems of the system itself and the important things that
 * happened to it, never the daily work (trips, vehicles, tasks, delays). Pure: which health checks are reported, and
 * how a stored event is read. Storing is in events-server.ts and migration 20261228200000_system_events.sql.
 */
import { severeLevel, type HealthCheck, type HealthCheckKey, type SystemHealth } from "./health";

export const SYSTEM_EVENT_KINDS = ["check", "page_error", "sign_in_blocked", "stopped", "restarted", "jobs_paused"] as const;
export type SystemEventKind = (typeof SYSTEM_EVENT_KINDS)[number];
export type SystemEventLevel = "critical" | "warning" | "info";

/** Trips not ended are daily work. Translation that is not connected is a choice, not something that happened. */
export type ReportedCheck = Exclude<HealthCheckKey, "staleTrips" | "translation">;
export const REPORTED_CHECKS = ["database", "cpu", "memory", "disk", "connections", "databaseSize", "storageSize", "backups", "delayMonitor", "cronJobs", "gpsRetention", "fileRetention", "accountErasure"] as const satisfies readonly ReportedCheck[];
export const isReportedCheck = (key: string): key is ReportedCheck => (REPORTED_CHECKS as readonly string[]).includes(key);

/** These jump for a moment in normal work, so a yellow one is told only when the next check finds it again. */
const MOMENTARY: ReadonlySet<HealthCheckKey> = new Set(["database", "cpu", "memory", "connections"]);

export type RecordedCheck = Readonly<{ subject: ReportedCheck; /** null: well, so its problem is solved. */ level: "critical" | "warning" | null; wait: boolean; details: HealthCheck["values"] }>;

/** What one look at the system says about each check. A check that could not be made is left out: it neither opens nor solves a problem. */
export function checksToRecord(health: SystemHealth): RecordedCheck[] {
  if (!health.metrics) return [];
  return health.checks.flatMap((check): RecordedCheck[] => {
    if (!isReportedCheck(check.key)) return [];
    const level = check.status === "critical" || check.status === "disconnected" || severeLevel(check) ? "critical" : check.status === "warning" ? "warning" : null;
    if (level === null && check.status !== "healthy") return [];
    return [{ subject: check.key, level, wait: level === "warning" && MOMENTARY.has(check.key), details: check.values }];
  });
}

export type SystemEvent = Readonly<{
  id: number;
  kind: SystemEventKind;
  subject: string;
  level: SystemEventLevel;
  openedAt: string;
  lastSeenAt: string;
  noticedAt: string;
  resolvedAt: string | null;
  times: number;
  details: HealthCheck["values"];
  /** Not read yet by the Developer. */
  isNew: boolean;
}>;

type EventRow = { id: number; kind: string; subject: string; level: SystemEventLevel; opened_at: string; last_seen_at: string; noticed_at: string; resolved_at: string | null; times: number; details: Record<string, number | string | null> | null };
export const EVENT_COLUMNS = "id,kind,subject,level,opened_at,last_seen_at,noticed_at,resolved_at,times,details";

/** A row as the page shows it; null when this version does not know its kind or its check. */
export function toSystemEvent(row: EventRow, seenAt: string): SystemEvent | null {
  const kind = SYSTEM_EVENT_KINDS.find((known) => known === row.kind);
  if (!kind || (kind === "check" && !isReportedCheck(row.subject))) return null;
  // Until the first visit the time is "-infinity", which is no date: everything is new.
  const seen = Date.parse(seenAt);
  return {
    id: row.id, kind, subject: row.subject, level: row.level, openedAt: row.opened_at, lastSeenAt: row.last_seen_at, noticedAt: row.noticed_at, resolvedAt: row.resolved_at,
    times: row.times, details: row.details ?? {}, isNew: Number.isNaN(seen) || Date.parse(row.noticed_at) > seen,
  };
}

/** Open problems, the worst first and then by how important the check is. */
export function sortOpen(events: readonly SystemEvent[]): SystemEvent[] {
  const rank = (event: SystemEvent) => (event.level === "critical" ? 0 : 100) + (event.kind === "check" ? REPORTED_CHECKS.indexOf(event.subject as ReportedCheck) : 50);
  return [...events].sort((a, b) => rank(a) - rank(b) || Date.parse(b.noticedAt) - Date.parse(a.noticedAt));
}

/** Where the Developer sees more about it; null when there is no page for it. */
export function eventHref(event: Pick<SystemEvent, "kind">): string | null {
  switch (event.kind) {
    case "check": return "/";
    case "sign_in_blocked": return "/activity?filter=failures";
    default: return null;
  }
}

/** A visitor who left, or a connection that dropped, is not a failure of the page. */
export function isVisitorGone(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return name === "AbortError" || name === "ResponseAborted" || code === "ECONNRESET" || code === "ERR_STREAM_PREMATURE_CLOSE";
}
