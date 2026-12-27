import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateHealth, formatBytes, notStarted, overallStatus, PLAN_LIMITS, readSchedule, type SystemMetrics } from "./health";

const now = Date.parse("2026-12-16T12:00:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
const base = (): SystemMetrics => ({
  measured_at: ago(0),
  database_bytes: 100 * 1024 * 1024,
  tables: [],
  connections: { total: 8, active: 1, idle: 7, idle_in_transaction: 0, max: 60 },
  cache_hit_ratio: 0.999,
  storage: [{ bucket: "photos", public: false, objects: 10, bytes: 200 * 1024 * 1024 }],
  cron_jobs: [{ jobname: "suc-delay-monitor", schedule: "* * * * *", active: true, last_status: "succeeded", last_start: ago(0.5 / 60), last_end: ago(0.4 / 60), last_message: "1 row", failures_24h: 0, runs_24h: 1440 }],
  maintenance_runs: [
    { job: "gps_retention", status: "succeeded", started_at: ago(10), finished_at: ago(10), details: {}, error: null, last_success: ago(10) },
    { job: "backup-local", status: "succeeded", started_at: ago(5), finished_at: ago(5), details: {}, error: null, last_success: ago(5) },
    { job: "file_retention", status: "succeeded", started_at: ago(8), finished_at: ago(8), details: { photo: { deleting: true, due: 4, deleted: 4 }, voice: { deleting: false, due: 2 } }, error: null, last_success: ago(8) },
    { job: "account_erasure", status: "succeeded", started_at: ago(8), finished_at: ago(8), details: { erasing: false, due: 1 }, error: null, last_success: ago(8) },
  ],
  gps: { retention_days: 30, oldest_point: ago(24 * 29), estimated_points: 1000 },
  open_trips: { total: 2, older_than_12h: 0 },
  growth: [],
});
const run = (metrics: SystemMetrics | null) => evaluateHealth(metrics, { latencyMs: metrics ? 200 : null, error: metrics ? null : "fetch", limits: PLAN_LIMITS.free, now, translation: true });
const check = (metrics: SystemMetrics, key: string) => run(metrics).checks.find((entry) => entry.key === key)!.status;

test("every check verified and within limits: healthy", () => {
  assert.equal(run(base()).status, "healthy");
});

test("unreadable snapshot is disconnected, never healthy", () => {
  const health = run(null);
  assert.equal(health.status, "disconnected");
  assert.equal(health.metrics, null);
});

test("no backup recorded is unknown, and the overall status is not healthy", () => {
  const metrics = { ...base(), maintenance_runs: base().maintenance_runs.filter((entry) => entry.job !== "backup-local") };
  assert.equal(check(metrics, "backups"), "unknown");
  assert.equal(run(metrics).status, "unknown");
});

test("daily file and account jobs: unknown before the first run, warning when stale or failed", () => {
  for (const [job, key] of [["file_retention", "fileRetention"], ["account_erasure", "accountErasure"]] as const) {
    const others = base().maintenance_runs.filter((entry) => entry.job !== job);
    const last = base().maintenance_runs.find((entry) => entry.job === job)!;
    assert.equal(check({ ...base(), maintenance_runs: others }, key), "unknown");
    assert.equal(check(base(), key), "healthy");
    assert.equal(check({ ...base(), maintenance_runs: [...others, { ...last, last_success: ago(49) }] }, key), "warning");
    assert.equal(check({ ...base(), maintenance_runs: [...others, { ...last, status: "failed", last_success: null }] }, key), "warning");
  }
  const values = run(base()).checks.find((entry) => entry.key === "fileRetention")!.values;
  assert.deepEqual(values, { hoursSinceSuccess: 8, photosOn: 1, photosDue: 4, photosDeleted: 4, voiceOn: 0, voiceDue: 2, voiceDeleted: null });
});

test("backup age: warning after 26 h, critical after 48 h", () => {
  const at = (hours: number) => ({ ...base(), maintenance_runs: [base().maintenance_runs[0], { ...base().maintenance_runs[1], last_success: ago(hours) }] });
  assert.equal(check(at(27), "backups"), "warning");
  assert.equal(check(at(49), "backups"), "critical");
});

test("database and Storage size against the plan: 70 % warning, 90 % critical", () => {
  assert.equal(check({ ...base(), database_bytes: 360 * 1024 * 1024 }, "databaseSize"), "warning");
  assert.equal(check({ ...base(), database_bytes: 460 * 1024 * 1024 }, "databaseSize"), "critical");
  assert.equal(check({ ...base(), storage: [{ bucket: "a", public: false, objects: 1, bytes: 0.95 * 1024 ** 3 }] }, "storageSize"), "critical");
});

test("delay monitor: no run for 5 minutes is critical; failures in 24 h are a warning", () => {
  const job = base().cron_jobs[0];
  assert.equal(check({ ...base(), cron_jobs: [{ ...job, last_start: ago(10 / 60) }] }, "delayMonitor"), "critical");
  assert.equal(check({ ...base(), cron_jobs: [{ ...job, failures_24h: 3 }] }, "delayMonitor"), "warning");
});

test("open trips older than 12 h are a warning", () => {
  assert.equal(check({ ...base(), open_trips: { total: 4, older_than_12h: 4 } }, "staleTrips"), "warning");
});

test("Google Translation is connected or not; not connected is a warning, never an outage", () => {
  const health = (translation: boolean) => evaluateHealth(base(), { latencyMs: 200, error: null, limits: PLAN_LIMITS.free, now, translation });
  assert.deepEqual(health(true).checks.at(-1), { key: "translation", status: "healthy", values: {} });
  assert.equal(health(false).checks.at(-1)!.status, "warning");
  assert.equal(health(false).status, "warning");
});

test("overall status precedence and byte formatting", () => {
  assert.equal(overallStatus(["healthy", "unknown", "warning"]), "warning");
  assert.equal(overallStatus(["warning", "critical"]), "critical");
  assert.equal(overallStatus([]), "unknown");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(211083165), "201 MB");
});

test("not started: only jobs that never ran, never a healthy, failed or unverifiable check", () => {
  const never = (metrics: SystemMetrics) => run(metrics).checks.filter(notStarted).map((entry) => entry.key);
  assert.deepEqual(never(base()), []);
  const job = base().cron_jobs[0];
  const fresh = { ...base(), maintenance_runs: [], cron_jobs: [job, { ...job, jobname: "suc-audit-retention", last_start: null, last_status: null, runs_24h: 0 }] };
  assert.deepEqual(never(fresh), ["cronJobs", "gpsRetention", "fileRetention", "accountErasure", "backups"]);
  assert.equal(run(fresh).status, "unknown");
  assert.deepEqual(never({ ...base(), cron_jobs: [] }), []);
  const failed = { ...base().maintenance_runs[2], status: "failed", last_success: null };
  assert.deepEqual(never({ ...base(), maintenance_runs: [base().maintenance_runs[0], base().maintenance_runs[1], failed, base().maintenance_runs[3]] }), []);
});

test("schedules in words: every minute, daily, anything else as written", () => {
  assert.equal(readSchedule("* * * * *"), "everyMinute");
  assert.deepEqual(readSchedule("45 2 * * *"), { hour: 2, minute: 45 });
  assert.equal(readSchedule("*/5 * * * 1"), null);
});
