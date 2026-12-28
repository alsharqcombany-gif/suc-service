/**
 * System health for the Developer dashboard: turns one metrics snapshot
 * (`developer_system_metrics()`) and the server's own figures into checks with
 * an honest status, then into one state for the system. A check that cannot be
 * verified is "unknown", never "healthy". Pure; loading is in server.ts.
 */

import type { HostUsage } from "./host-metrics";

export type HealthStatus = "healthy" | "warning" | "critical" | "disconnected" | "unknown";

export type SystemMetrics = Readonly<{
  measured_at: string;
  database_bytes: number;
  tables: readonly { name: string; total_bytes: number; estimated_rows: number }[];
  connections: { total: number; active: number; idle: number; idle_in_transaction: number; max: number };
  cache_hit_ratio: number | null;
  storage: readonly { bucket: string; public: boolean; objects: number; bytes: number }[];
  cron_jobs: readonly {
    jobname: string; schedule: string; active: boolean;
    last_status: string | null; last_start: string | null; last_end: string | null; last_message: string | null;
    failures_24h: number; runs_24h: number;
  }[];
  maintenance_runs: readonly { job: string; status: string; started_at: string; finished_at: string | null; details: Record<string, unknown>; error: string | null; last_success: string | null }[];
  gps: { retention_days: number | null; oldest_point: string | null; estimated_points: number };
  open_trips: { total: number; older_than_12h: number };
  growth: readonly { taken_on: string; database_bytes: number; storage_bytes: number; storage_objects: number }[];
}>;

export type PlanName = "free" | "pro" | "team";
/** Where the plan's name came from: Supabase itself, or our own setting because Supabase is not connected, refused the token or could not be read. */
export type PlanSource = "supabase" | "notConnected" | "refused" | "unreadable";

export type PlanLimits = Readonly<{ plan: PlanName; databaseBytes: number; storageBytes: number; egressBytes: number }>;

const MB = 1024 * 1024;
const GB = 1024 * MB;
/** Supabase plan quotas (Free: 500 MB database, 1 GB Storage, 5 GB egress; Pro and Team: 8 GB, 100 GB, 250 GB). */
export const PLAN_LIMITS: Record<PlanLimits["plan"], PlanLimits> = {
  free: { plan: "free", databaseBytes: 500 * MB, storageBytes: 1 * GB, egressBytes: 5 * GB },
  pro: { plan: "pro", databaseBytes: 8 * GB, storageBytes: 100 * GB, egressBytes: 250 * GB },
  team: { plan: "team", databaseBytes: 8 * GB, storageBytes: 100 * GB, egressBytes: 250 * GB },
};

export type HealthCheckKey = "database" | "cpu" | "memory" | "disk" | "databaseSize" | "storageSize" | "connections" | "cronJobs" | "delayMonitor" | "gpsRetention" | "fileRetention" | "accountErasure" | "backups" | "staleTrips" | "translation";

export type HealthCheck = Readonly<{ key: HealthCheckKey; status: HealthStatus; /** Values for the message (sizes in bytes, ages in hours, …). */ values: Record<string, number | string | null> }>;

/**
 * The system in one word (user request 2026-12-28): collapsed only for something the app cannot work without; at risk
 * when the app works but data or alerts can be lost; small problems are yellow and leave it stable. Disconnected: this
 * browser cannot reach the app, which says nothing about the system.
 */
export type SystemState = "stable" | "atRisk" | "collapsed" | "unknown" | "disconnected";

export type SystemHealth = Readonly<{
  state: SystemState;
  checkedAt: string;
  /** Round trip of the metrics query from the app server, ms; null when it failed. */
  latencyMs: number | null;
  checks: HealthCheck[];
  metrics: SystemMetrics | null;
  limits: PlanLimits;
  planSource: PlanSource;
  /** Why the snapshot could not be read (an error code only). */
  error: string | null;
}>;

const HOUR = 3_600_000;
/** Where each check starts to warn or fail. `measureOf` draws the same limits, so a chart never disagrees with its status. */
const SPACE_WARNING = 0.7;
const SPACE_CRITICAL = 0.9;
const LATENCY_LIMIT_MS = 3000;
const MONITOR_LIMIT_MINUTES = 5;
const DAILY_JOB_LIMIT_HOURS = 48;
const BACKUP_WARNING_HOURS = 26;
/** Processor, as a share of all cores; the memory and disk of the server. At 95 % of the disk Supabase stops the database from saving. */
const CPU_WARNING = 0.7;
const CPU_CRITICAL = 0.9;
const HOST_WARNING = 0.8;
const HOST_CRITICAL = 0.95;

/** Every check, the most important first: the order they are shown in. */
export const CHECK_ORDER: readonly HealthCheckKey[] = ["database", "cpu", "memory", "disk", "connections", "databaseSize", "storageSize", "backups", "delayMonitor", "cronJobs", "staleTrips", "gpsRetention", "fileRetention", "accountErasure", "translation"];
/** The app cannot work without these. */
const VITAL: ReadonlySet<HealthCheckKey> = new Set(["database", "cpu", "memory", "disk", "connections"]);
/** The app works without these, but data or alerts can be lost. The plan's database size is billing; the disk is what fills up. */
const IMPORTANT: ReadonlySet<HealthCheckKey> = new Set(["databaseSize", "storageSize", "backups", "delayMonitor", "cronJobs"]);
const ratioStatus = (used: number, limit: number): HealthStatus => (used >= limit * SPACE_CRITICAL ? "critical" : used >= limit * SPACE_WARNING ? "warning" : "healthy");
const ageHours = (iso: string | null | undefined, now: number) => (iso ? Math.max(0, (now - Date.parse(iso)) / HOUR) : null);
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** One scheduled job: failing (switched off, last run failed, or more than 10 % failures in 24 h), never run, or fine. */
export function jobState(job: SystemMetrics["cron_jobs"][number]): "ok" | "failing" | "notRun" {
  if (!job.active || job.last_status === "failed" || (job.runs_24h > 0 && job.failures_24h / job.runs_24h > 0.1)) return "failing";
  return job.last_start === null ? "notRun" : "ok";
}

/** A check bad enough to change the state of the system: a vital one means collapsed, an important one at risk. */
export function severeLevel(check: HealthCheck): "vital" | "important" | null {
  const down = check.status === "critical" || check.status === "disconnected";
  if (VITAL.has(check.key)) return down ? "vital" : null;
  // No backup at all, or no delay monitor, is as bad as one that stopped long ago.
  const absent = check.status === "unknown" && (check.key === "backups" || check.key === "delayMonitor");
  return IMPORTANT.has(check.key) && (down || absent) ? "important" : null;
}

/** Never "stable" while something vital could not be verified. */
export function systemState(checks: readonly HealthCheck[]): SystemState {
  const levels = checks.map(severeLevel);
  if (levels.includes("vital")) return "collapsed";
  if (levels.includes("important")) return "atRisk";
  return checks.length === 0 || checks.some((check) => VITAL.has(check.key) && check.status === "unknown") ? "unknown" : "stable";
}

export function evaluateHealth(metrics: SystemMetrics | null, input: { latencyMs: number | null; error: string | null; limits: PlanLimits; planSource: PlanSource; now: number; /** The database server's figures; null when they could not be read. */ host: HostUsage | null; /** Google Translation accepts our key (user request 2026-12-27: connected or not, nothing more). */ translation: boolean }): SystemHealth {
  const { limits, planSource, now } = input;
  const checkedAt = new Date(now).toISOString();
  if (!metrics) {
    return { state: "collapsed", checkedAt, latencyMs: null, checks: [{ key: "database", status: "disconnected", values: { error: input.error } }], metrics: null, limits, planSource, error: input.error };
  }
  const checks: HealthCheck[] = [];
  const latency = input.latencyMs ?? 0;
  checks.push({ key: "database", status: latency > LATENCY_LIMIT_MS ? "warning" : "healthy", values: { latencyMs: input.latencyMs } });
  const { host } = input;
  const hostStatus = (used: number, total: number): HealthStatus => (used >= total * HOST_CRITICAL ? "critical" : used >= total * HOST_WARNING ? "warning" : "healthy");
  checks.push({
    key: "cpu",
    // Critical only when it has lasted: a short peak at 100 % is normal work.
    status: !host ? "unknown" : host.cpu >= CPU_CRITICAL && host.cpuSustained >= CPU_CRITICAL ? "critical" : host.cpu >= CPU_WARNING ? "warning" : "healthy",
    values: { used: host ? host.cpu * 100 : null, cores: host?.cores ?? null },
  });
  checks.push({ key: "memory", status: host ? hostStatus(host.memoryUsed, host.memoryTotal) : "unknown", values: { used: host?.memoryUsed ?? null, limit: host?.memoryTotal ?? null } });
  checks.push({ key: "disk", status: host ? hostStatus(host.diskUsed, host.diskTotal) : "unknown", values: { used: host?.diskUsed ?? null, limit: host?.diskTotal ?? null } });
  checks.push({ key: "databaseSize", status: ratioStatus(metrics.database_bytes, limits.databaseBytes), values: { used: metrics.database_bytes, limit: limits.databaseBytes } });
  const storageBytes = metrics.storage.reduce((sum, bucket) => sum + Number(bucket.bytes), 0);
  checks.push({ key: "storageSize", status: ratioStatus(storageBytes, limits.storageBytes), values: { used: storageBytes, limit: limits.storageBytes } });
  checks.push({ key: "connections", status: ratioStatus(metrics.connections.total, metrics.connections.max), values: { used: metrics.connections.total, limit: metrics.connections.max, idleInTransaction: metrics.connections.idle_in_transaction } });

  // Scheduled jobs: a failed last run or more than 10 % failures in 24 h is a warning; an inactive job is a warning.
  const jobs = metrics.cron_jobs;
  const failing = jobs.filter((job) => jobState(job) === "failing");
  const neverRan = jobs.filter((job) => job.active && job.last_start === null);
  checks.push({
    key: "cronJobs",
    status: jobs.length === 0 ? "unknown" : failing.length > 0 ? "warning" : neverRan.length > 0 ? "unknown" : "healthy",
    values: { jobs: jobs.length, failing: failing.map((job) => job.jobname).join(", ") || null, notRunYet: neverRan.map((job) => job.jobname).join(", ") || null },
  });

  // The delay monitor runs every minute: no run for 5 minutes means delays are not being detected.
  const monitor = jobs.find((job) => job.jobname === "suc-delay-monitor");
  const monitorAge = ageHours(monitor?.last_start, now);
  checks.push({
    key: "delayMonitor",
    status: !monitor ? "unknown" : monitorAge === null || monitorAge > MONITOR_LIMIT_MINUTES / 60 ? "critical" : monitor.last_status === "failed" ? "warning" : monitor.failures_24h > 0 ? "warning" : "healthy",
    values: { minutesSinceRun: monitorAge === null ? null : Math.round(monitorAge * 60), failures24h: monitor?.failures_24h ?? null, runs24h: monitor?.runs_24h ?? null },
  });

  const run = (job: string) => metrics.maintenance_runs.find((entry) => entry.job === job);
  const gps = run("gps_retention");
  const gpsAge = ageHours(gps?.last_success, now);
  checks.push({
    key: "gpsRetention",
    status: gpsAge === null ? "unknown" : gps?.status === "failed" || gpsAge > DAILY_JOB_LIMIT_HOURS ? "warning" : "healthy",
    values: { hoursSinceSuccess: round1(gpsAge), retentionDays: metrics.gps.retention_days, oldestPoint: metrics.gps.oldest_point },
  });

  // The app's own daily jobs (vercel.json crons), so they are not pg_cron jobs. While their switches are off they only count.
  const appJob = (job: string) => {
    const last = run(job);
    const age = ageHours(last?.last_success, now);
    const status: HealthStatus = last?.status === "failed" ? "warning" : age === null ? "unknown" : age > DAILY_JOB_LIMIT_HOURS ? "warning" : "healthy";
    return { status, hours: round1(age), details: last?.details ?? {} };
  };
  const files = appJob("file_retention");
  const kind = (key: string) => {
    const value = files.details[key] as { deleting?: unknown; due?: unknown; deleted?: unknown } | undefined;
    const count = (figure: unknown) => (typeof figure === "number" ? figure : null);
    return { on: value?.deleting === true ? 1 : 0, due: count(value?.due), deleted: count(value?.deleted) };
  };
  const photos = kind("photo");
  const voice = kind("voice");
  checks.push({
    key: "fileRetention",
    status: files.status,
    values: { hoursSinceSuccess: files.hours, photosOn: photos.on, photosDue: photos.due, photosDeleted: photos.deleted, voiceOn: voice.on, voiceDue: voice.due, voiceDeleted: voice.deleted },
  });
  const erasure = appJob("account_erasure");
  const figure = (key: string) => (typeof erasure.details[key] === "number" ? (erasure.details[key] as number) : null);
  checks.push({ key: "accountErasure", status: erasure.status, values: { hoursSinceSuccess: erasure.hours, on: erasure.details.erasing === true ? 1 : 0, due: figure("due"), erased: figure("erased") } });

  // Backups: the newest verified run of any backup tool. None recorded: unknown, never healthy.
  const backups = ["backup-local", "backup-github"].map(run).filter((entry) => entry !== undefined);
  const lastBackup = backups.map((entry) => entry.last_success).filter((at): at is string => at !== null).sort().at(-1) ?? null;
  const backupAge = ageHours(lastBackup, now);
  checks.push({
    key: "backups",
    status: backupAge === null ? "unknown" : backupAge > DAILY_JOB_LIMIT_HOURS ? "critical" : backupAge > BACKUP_WARNING_HOURS ? "warning" : backups.some((entry) => entry.status === "failed") ? "warning" : "healthy",
    values: { hoursSinceSuccess: round1(backupAge), lastSuccess: lastBackup, tools: backups.map((entry) => `${entry.job}:${entry.status}`).join(", ") || null },
  });

  checks.push({ key: "staleTrips", status: metrics.open_trips.older_than_12h > 0 ? "warning" : "healthy", values: { count: metrics.open_trips.older_than_12h, open: metrics.open_trips.total } });

  // Without it texts stay in the language they were typed in and nothing else stops, so never worse than a warning.
  checks.push({ key: "translation", status: input.translation ? "healthy" : "warning", values: {} });

  checks.sort((a, b) => CHECK_ORDER.indexOf(a.key) - CHECK_ORDER.indexOf(b.key));
  return { state: systemState(checks), checkedAt, latencyMs: input.latencyMs, checks, metrics, limits, planSource, error: null };
}

/**
 * An unknown check whose job has simply never run (a new system, or a job that is not switched on yet), as opposed to
 * one that could not be verified. Display only: the status stays "unknown", so the system is never called healthy.
 */
export function notStarted(check: HealthCheck): boolean {
  if (check.status !== "unknown") return false;
  switch (check.key) {
    case "cronJobs": return Boolean(check.values.notRunYet);
    case "gpsRetention":
    case "fileRetention":
    case "accountErasure":
    case "backups": return check.values.hoursSinceSuccess === null;
    default: return false;
  }
}

export type HealthMeasure = Readonly<{ used: number; limit: number; /** Where the warning starts, when that is before the limit. */ warnAt: number | null; unit: "percent" | "bytes" | "count" | "milliseconds" | "minutes" | "hours" }>;

/**
 * A check as one amount against its limit, for drawing a meter: space used, or time since the last good run. A fuller
 * meter is always closer to the limit. Null: the check has no amount (or none was read), so nothing is drawn.
 */
export function measureOf(check: HealthCheck): HealthMeasure | null {
  const amount = (value: number | string | null | undefined) => (typeof value === "number" ? value : null);
  const measure = (used: number | null, limit: number | null, warnAt: number | null, unit: HealthMeasure["unit"]) => (used === null || limit === null || limit <= 0 ? null : { used, limit, warnAt, unit });
  const { values } = check;
  switch (check.key) {
    case "database": return measure(amount(values.latencyMs), LATENCY_LIMIT_MS, null, "milliseconds");
    case "cpu": return measure(amount(values.used), 100, CPU_WARNING * 100, "percent");
    case "memory":
    case "disk": {
      const total = amount(values.limit);
      return measure(amount(values.used), total, total === null ? null : total * HOST_WARNING, "bytes");
    }
    case "databaseSize":
    case "storageSize":
    case "connections": {
      const limit = amount(values.limit);
      return measure(amount(values.used), limit, limit === null ? null : limit * SPACE_WARNING, check.key === "connections" ? "count" : "bytes");
    }
    case "delayMonitor": return measure(amount(values.minutesSinceRun), MONITOR_LIMIT_MINUTES, null, "minutes");
    case "gpsRetention":
    case "fileRetention":
    case "accountErasure": return measure(amount(values.hoursSinceSuccess), DAILY_JOB_LIMIT_HOURS, null, "hours");
    case "backups": return measure(amount(values.hoursSinceSuccess), DAILY_JOB_LIMIT_HOURS, BACKUP_WARNING_HOURS, "hours");
    default: return null;
  }
}

/** Bytes as a short human value (B, KB, MB, GB; 1024-based). */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}
