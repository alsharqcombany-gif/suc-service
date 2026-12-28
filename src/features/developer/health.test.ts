import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateHealth, formatBytes, jobState, measureOf, notStarted, PLAN_LIMITS, severeLevel, systemState, type SystemMetrics } from "./health";
import type { HostUsage } from "./host-metrics";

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
const calm: HostUsage = { cpu: 0.05, cpuSustained: 0.02, cores: 2, memoryUsed: 45, memoryTotal: 100, diskUsed: 20, diskTotal: 100 };
const run = (metrics: SystemMetrics | null, host: HostUsage | null = calm) => evaluateHealth(metrics, { latencyMs: metrics ? 200 : null, error: metrics ? null : "fetch", limits: PLAN_LIMITS.free, planSource: "supabase", now, host, translation: true });
const check = (metrics: SystemMetrics, key: string) => run(metrics).checks.find((entry) => entry.key === key)!.status;

test("every check verified and within limits: stable", () => {
  assert.equal(run(base()).state, "stable");
  assert.ok(run(base()).checks.every((entry) => entry.status === "healthy"));
});

test("a database that cannot be read is a collapsed system", () => {
  const health = run(null);
  assert.equal(health.state, "collapsed");
  assert.equal(health.metrics, null);
});

test("no backup recorded is unknown, and the system is at risk", () => {
  const metrics = { ...base(), maintenance_runs: base().maintenance_runs.filter((entry) => entry.job !== "backup-local") };
  assert.equal(check(metrics, "backups"), "unknown");
  assert.equal(run(metrics).state, "atRisk");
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
  const health = (translation: boolean) => evaluateHealth(base(), { latencyMs: 200, error: null, limits: PLAN_LIMITS.free, planSource: "supabase", now, host: calm, translation });
  assert.deepEqual(health(true).checks.at(-1), { key: "translation", status: "healthy", values: {} });
  assert.equal(health(false).checks.at(-1)!.status, "warning");
  assert.equal(health(false).state, "stable");
});

test("byte formatting", () => {
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(211083165), "201 MB");
});

test("not started: only jobs that never ran, never a healthy, failed or unverifiable check", () => {
  const never = (metrics: SystemMetrics) => run(metrics).checks.filter(notStarted).map((entry) => entry.key);
  assert.deepEqual(never(base()), []);
  const job = base().cron_jobs[0];
  const fresh = { ...base(), maintenance_runs: [], cron_jobs: [job, { ...job, jobname: "suc-audit-retention", last_start: null, last_status: null, runs_24h: 0 }] };
  assert.deepEqual(never(fresh), ["backups", "cronJobs", "gpsRetention", "fileRetention", "accountErasure"]);
  assert.equal(run(fresh).state, "atRisk");
  assert.deepEqual(never({ ...base(), cron_jobs: [] }), []);
  const failed = { ...base().maintenance_runs[2], status: "failed", last_success: null };
  assert.deepEqual(never({ ...base(), maintenance_runs: [base().maintenance_runs[0], base().maintenance_runs[1], failed, base().maintenance_runs[3]] }), []);
});

test("meters use the same limits as the statuses", () => {
  const measure = (metrics: SystemMetrics, key: string) => measureOf(run(metrics).checks.find((entry) => entry.key === key)!);
  assert.deepEqual(measure(base(), "database"), { used: 200, limit: 3000, warnAt: null, unit: "milliseconds" });
  assert.deepEqual(measure(base(), "connections"), { used: 8, limit: 60, warnAt: 42, unit: "count" });
  assert.deepEqual(measure(base(), "backups"), { used: 5, limit: 48, warnAt: 26, unit: "hours" });
  const limit = PLAN_LIMITS.free.databaseBytes;
  const warnAt = measure(base(), "databaseSize")!.warnAt!;
  assert.equal(warnAt / limit, 0.7);
  assert.equal(check({ ...base(), database_bytes: warnAt - 1 }, "databaseSize"), "healthy");
  assert.equal(check({ ...base(), database_bytes: warnAt }, "databaseSize"), "warning");
});

test("no meter without an amount: never run, unreadable, or a check that is not an amount", () => {
  const checks = run({ ...base(), maintenance_runs: [] }).checks;
  for (const key of ["backups", "fileRetention", "gpsRetention", "cronJobs", "staleTrips", "translation"]) assert.equal(measureOf(checks.find((entry) => entry.key === key)!), null);
  assert.equal(measureOf(run(null).checks[0]), null);
});

test("job state: failing, never run, or fine", () => {
  const job = base().cron_jobs[0];
  assert.equal(jobState(job), "ok");
  assert.equal(jobState({ ...job, last_status: "failed" }), "failing");
  assert.equal(jobState({ ...job, active: false }), "failing");
  assert.equal(jobState({ ...job, runs_24h: 10, failures_24h: 2 }), "failing");
  assert.equal(jobState({ ...job, last_status: null, last_start: null, runs_24h: 0 }), "notRun");
});

test("processor, memory and disk: warning, then critical", () => {
  const host = (change: Partial<HostUsage>, key: string) => run(base(), { ...calm, ...change }).checks.find((entry) => entry.key === key)!.status;
  assert.equal(host({ cpu: 0.69 }, "cpu"), "healthy");
  assert.equal(host({ cpu: 0.7 }, "cpu"), "warning");
  assert.equal(host({ cpu: 1, cpuSustained: 0.3 }, "cpu"), "warning", "a short peak");
  assert.equal(host({ cpu: 0.95, cpuSustained: 0.95 }, "cpu"), "critical");
  for (const [key, field] of [["memory", "memoryUsed"], ["disk", "diskUsed"]] as const) {
    assert.equal(host({ [field]: 79 }, key), "healthy");
    assert.equal(host({ [field]: 80 }, key), "warning");
    assert.equal(host({ [field]: 95 }, key), "critical");
  }
});

test("system state: collapsed for what the app cannot work without, at risk for data and alerts, stable for small things", () => {
  const job = base().cron_jobs[0];
  const old = base().maintenance_runs.map((entry) => (entry.job === "backup-local" ? { ...entry, last_success: ago(60) } : entry));
  assert.equal(run(base(), { ...calm, diskUsed: 96 }).state, "collapsed");
  assert.equal(run(base(), { ...calm, cpu: 1, cpuSustained: 1 }).state, "collapsed");
  assert.equal(run({ ...base(), connections: { ...base().connections, total: 58 } }).state, "collapsed");
  assert.equal(run({ ...base(), maintenance_runs: old }).state, "atRisk");
  assert.equal(run({ ...base(), cron_jobs: [{ ...job, last_start: ago(1) }] }).state, "atRisk");
  assert.equal(run({ ...base(), database_bytes: 499 * 1024 * 1024 }).state, "atRisk", "the plan's size is billing, not an outage");
  assert.equal(run({ ...base(), open_trips: { total: 9, older_than_12h: 9 } }).state, "stable");
  assert.equal(run(base(), { ...calm, memoryUsed: 85 }).state, "stable");
  assert.equal(run({ ...base(), maintenance_runs: old }, { ...calm, diskUsed: 96 }).state, "collapsed", "the worst one counts");
});

test("server figures that could not be read: unknown, never stable and never collapsed", () => {
  const health = run(base(), null);
  assert.deepEqual(health.checks.filter((entry) => entry.status === "unknown").map((entry) => entry.key), ["cpu", "memory", "disk"]);
  assert.equal(health.state, "unknown");
  assert.equal(systemState([]), "unknown");
  assert.deepEqual(health.checks.map(measureOf).slice(1, 4), [null, null, null]);
});

test("checks come most important first, and only severe ones change the state", () => {
  assert.deepEqual(run(base()).checks.map((entry) => entry.key).slice(0, 4), ["database", "cpu", "memory", "disk"]);
  assert.equal(severeLevel({ key: "staleTrips", status: "critical", values: {} }), null);
});
