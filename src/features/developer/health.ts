/**
 * System health for the Developer dashboard: turns one metrics snapshot
 * (`developer_system_metrics()`) into checks with an honest status. A check
 * that cannot be verified is "unknown", never "healthy"; the overall status is
 * never healthy while any check is unknown. Pure; loading is in server.ts.
 */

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

export type PlanLimits = Readonly<{ plan: "free" | "pro"; databaseBytes: number; storageBytes: number; egressBytes: number }>;

const MB = 1024 * 1024;
const GB = 1024 * MB;
/** Supabase plan quotas (Free: 500 MB database, 1 GB Storage, 5 GB egress; Pro: 8 GB, 100 GB, 250 GB). */
export const PLAN_LIMITS: Record<PlanLimits["plan"], PlanLimits> = {
  free: { plan: "free", databaseBytes: 500 * MB, storageBytes: 1 * GB, egressBytes: 5 * GB },
  pro: { plan: "pro", databaseBytes: 8 * GB, storageBytes: 100 * GB, egressBytes: 250 * GB },
};

export type HealthCheckKey = "database" | "databaseSize" | "storageSize" | "connections" | "cronJobs" | "delayMonitor" | "gpsRetention" | "imageRetention" | "backups" | "staleTrips";

export type HealthCheck = Readonly<{ key: HealthCheckKey; status: HealthStatus; /** Values for the message (sizes in bytes, ages in hours, …). */ values: Record<string, number | string | null> }>;

export type SystemHealth = Readonly<{
  status: HealthStatus;
  checkedAt: string;
  /** Round trip of the metrics query from the app server, ms; null when it failed. */
  latencyMs: number | null;
  checks: HealthCheck[];
  metrics: SystemMetrics | null;
  limits: PlanLimits;
  /** Why the snapshot could not be read (an error code only). */
  error: string | null;
}>;

const HOUR = 3_600_000;
/** Uploaded images are kept this long when a run does not report the setting (`retention_settings.uploaded_images`). */
const IMAGE_RETENTION_DEFAULT_DAYS = 90;
const ratioStatus = (used: number, limit: number): HealthStatus => (used >= limit * 0.9 ? "critical" : used >= limit * 0.7 ? "warning" : "healthy");
const ageHours = (iso: string | null | undefined, now: number) => (iso ? Math.max(0, (now - Date.parse(iso)) / HOUR) : null);
const round1 = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** Overall status: disconnected or critical first, then warning, then unknown; healthy only when every check is. */
export function overallStatus(statuses: readonly HealthStatus[]): HealthStatus {
  for (const status of ["disconnected", "critical", "warning", "unknown"] as const) if (statuses.includes(status)) return status;
  return statuses.length > 0 ? "healthy" : "unknown";
}

export function evaluateHealth(metrics: SystemMetrics | null, input: { latencyMs: number | null; error: string | null; limits: PlanLimits; now: number }): SystemHealth {
  const { limits, now } = input;
  const checkedAt = new Date(now).toISOString();
  if (!metrics) {
    return { status: "disconnected", checkedAt, latencyMs: null, checks: [{ key: "database", status: "disconnected", values: { error: input.error } }], metrics: null, limits, error: input.error };
  }
  const checks: HealthCheck[] = [];
  const latency = input.latencyMs ?? 0;
  checks.push({ key: "database", status: latency > 3000 ? "warning" : "healthy", values: { latencyMs: input.latencyMs } });
  checks.push({ key: "databaseSize", status: ratioStatus(metrics.database_bytes, limits.databaseBytes), values: { used: metrics.database_bytes, limit: limits.databaseBytes } });
  const storageBytes = metrics.storage.reduce((sum, bucket) => sum + Number(bucket.bytes), 0);
  checks.push({ key: "storageSize", status: ratioStatus(storageBytes, limits.storageBytes), values: { used: storageBytes, limit: limits.storageBytes } });
  checks.push({ key: "connections", status: ratioStatus(metrics.connections.total, metrics.connections.max), values: { used: metrics.connections.total, limit: metrics.connections.max, idleInTransaction: metrics.connections.idle_in_transaction } });

  // Scheduled jobs: a failed last run or more than 10 % failures in 24 h is a warning; an inactive job is a warning.
  const jobs = metrics.cron_jobs;
  const failing = jobs.filter((job) => !job.active || job.last_status === "failed" || (job.runs_24h > 0 && job.failures_24h / job.runs_24h > 0.1));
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
    status: !monitor ? "unknown" : monitorAge === null || monitorAge > 5 / 60 ? "critical" : monitor.last_status === "failed" ? "warning" : monitor.failures_24h > 0 ? "warning" : "healthy",
    values: { minutesSinceRun: monitorAge === null ? null : Math.round(monitorAge * 60), failures24h: monitor?.failures_24h ?? null, runs24h: monitor?.runs_24h ?? null },
  });

  const run = (job: string) => metrics.maintenance_runs.find((entry) => entry.job === job);
  const gps = run("gps_retention");
  const gpsAge = ageHours(gps?.last_success, now);
  checks.push({
    key: "gpsRetention",
    status: gpsAge === null ? "unknown" : gps?.status === "failed" || gpsAge > 48 ? "warning" : "healthy",
    values: { hoursSinceSuccess: round1(gpsAge), retentionDays: metrics.gps.retention_days, oldestPoint: metrics.gps.oldest_point },
  });

  // Image retention runs in the app (GET /api/cron/image-retention, daily), so it is not a pg_cron job.
  const images = run("image_retention");
  const imagesAge = ageHours(images?.last_success, now);
  const imageDays = typeof images?.details.days === "number" ? images.details.days : IMAGE_RETENTION_DEFAULT_DAYS;
  checks.push({
    key: "imageRetention",
    status: imagesAge === null ? "unknown" : images?.status === "failed" || imagesAge > 48 ? "warning" : "healthy",
    values: { hoursSinceSuccess: round1(imagesAge), retentionDays: imageDays },
  });

  // Backups: the newest verified run of any backup tool. None recorded: unknown, never healthy.
  const backups = ["backup-local", "backup-github"].map(run).filter((entry) => entry !== undefined);
  const lastBackup = backups.map((entry) => entry.last_success).filter((at): at is string => at !== null).sort().at(-1) ?? null;
  const backupAge = ageHours(lastBackup, now);
  checks.push({
    key: "backups",
    status: backupAge === null ? "unknown" : backupAge > 48 ? "critical" : backupAge > 26 ? "warning" : backups.some((entry) => entry.status === "failed") ? "warning" : "healthy",
    values: { hoursSinceSuccess: round1(backupAge), lastSuccess: lastBackup, tools: backups.map((entry) => `${entry.job}:${entry.status}`).join(", ") || null },
  });

  checks.push({ key: "staleTrips", status: metrics.open_trips.older_than_12h > 0 ? "warning" : "healthy", values: { count: metrics.open_trips.older_than_12h, open: metrics.open_trips.total } });

  return { status: overallStatus(checks.map((check) => check.status)), checkedAt, latencyMs: input.latencyMs, checks, metrics, limits, error: null };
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
