import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checksToRecord, eventHref, isVisitorGone, REPORTED_CHECKS, sortOpen, SYSTEM_EVENT_KINDS, toSystemEvent, type SystemEvent } from "./events";
import { CHECK_ORDER, evaluateHealth, PLAN_LIMITS, type SystemMetrics } from "./health";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const run = (job: string, hours: number) => ({ job, status: "succeeded", started_at: ago(hours), finished_at: ago(hours), details: {}, error: null, last_success: ago(hours) });
const metrics = (change: Partial<SystemMetrics> = {}): SystemMetrics => ({
  measured_at: ago(0), database_bytes: 1024, tables: [], connections: { total: 5, active: 1, idle: 4, idle_in_transaction: 0, max: 60 }, cache_hit_ratio: 1, storage: [],
  cron_jobs: [{ jobname: "suc-delay-monitor", schedule: "* * * * *", active: true, last_status: "succeeded", last_start: ago(0), last_end: ago(0), last_message: null, failures_24h: 0, runs_24h: 1440 }],
  maintenance_runs: [run("backup-local", 2), run("gps_retention", 5)], gps: { retention_days: 30, oldest_point: null, estimated_points: 0 }, open_trips: { total: 4, older_than_12h: 3 }, growth: [], ...change,
});
const GB = 1024 ** 3;
const host = (memory = 0.4, cpu = 0.1) => ({ cpu, cpuSustained: cpu, cores: 2, memoryUsed: memory * GB, memoryTotal: GB, diskUsed: 0.2 * GB, diskTotal: GB });
const look = (data: SystemMetrics | null, server: ReturnType<typeof host> | null = host()) => checksToRecord(evaluateHealth(data, { latencyMs: 100, error: null, limits: PLAN_LIMITS.pro, planSource: "supabase", now: NOW, host: server, translation: false }));
const of = (list: ReturnType<typeof look>, subject: string) => list.find((check) => check.subject === subject);

describe("the Developer's notifications about the system", () => {
  it("never report daily work or a translation that is not connected", () => {
    const subjects: string[] = look(metrics()).map((check) => check.subject);
    assert.ok(!subjects.includes("staleTrips"), "three trips are open for over 12 hours, which is not the system's problem");
    assert.ok(!subjects.includes("translation"));
    assert.deepEqual([...CHECK_ORDER].filter((key) => !(REPORTED_CHECKS as readonly string[]).includes(key)), ["staleTrips", "translation"]);
  });

  it("solve a problem only when the check was made and is well", () => {
    assert.equal(of(look(metrics()), "memory")?.level, null);
    assert.equal(of(look(metrics(), null), "memory"), undefined, "the server's figures could not be read");
    assert.deepEqual(look(null), [], "the database did not answer");
    assert.equal(of(look(metrics()), "fileRetention"), undefined, "a job that has never run is not a problem");
  });

  it("tell a momentary yellow figure only when it is found again, and a red one at once", () => {
    assert.deepEqual([of(look(metrics(), host(0.85)), "memory")?.level, of(look(metrics(), host(0.85)), "memory")?.wait], ["warning", true]);
    assert.deepEqual([of(look(metrics(), host(0.97)), "memory")?.level, of(look(metrics(), host(0.97)), "memory")?.wait], ["critical", false]);
    assert.deepEqual([of(look(metrics({ maintenance_runs: [run("backup-local", 30)] })), "backups")?.level, of(look(metrics({ maintenance_runs: [run("backup-local", 30)] })), "backups")?.wait], ["warning", false]);
  });

  it("call a missing backup serious", () => {
    assert.equal(of(look(metrics({ maintenance_runs: [] })), "backups")?.level, "critical");
  });

  const row = { id: 1, kind: "check", subject: "cpu", level: "warning" as const, opened_at: ago(3), last_seen_at: ago(1), noticed_at: ago(2), resolved_at: null, times: 1, details: null };
  it("are new until the page was read", () => {
    assert.equal(toSystemEvent(row, "-infinity")?.isNew, true);
    assert.equal(toSystemEvent(row, ago(2.5))?.isNew, true);
    assert.equal(toSystemEvent(row, ago(2))?.isNew, false);
    assert.equal(toSystemEvent({ ...row, kind: "later_kind" }, ago(2)), null);
    assert.equal(toSystemEvent({ ...row, subject: "staleTrips" }, ago(2)), null);
  });

  it("put serious problems first, then by importance", () => {
    const event = (id: number, change: Partial<SystemEvent>) => ({ ...toSystemEvent({ ...row, id }, ago(0))!, ...change });
    const sorted = sortOpen([event(1, { subject: "gpsRetention" }), event(2, { subject: "memory" }), event(3, { subject: "backups", level: "critical" })]);
    assert.deepEqual(sorted.map((one) => one.id), [3, 2, 1]);
  });

  it("open the place they are about", () => {
    assert.equal(eventHref({ kind: "check" }), "/");
    assert.equal(eventHref({ kind: "sign_in_blocked" }), "/activity?filter=failures");
    assert.equal(eventHref({ kind: "stopped" }), null);
  });

  it("do not count a visitor who left as a failed page", () => {
    assert.equal(isVisitorGone(Object.assign(new Error("x"), { code: "ECONNRESET" })), true);
    assert.equal(isVisitorGone(new DOMException("x", "AbortError")), true);
    assert.equal(isVisitorGone(new TypeError("x")), false);
    assert.equal(isVisitorGone(null), false);
  });

  it("use the kinds the database accepts", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261228200000_system_events.sql"), "utf8");
    const accepted = /kind IN \(([^)]*)\)/.exec(sql)?.[1].match(/[a-z_]+/g);
    assert.deepEqual(accepted, [...SYSTEM_EVENT_KINDS]);
  });
});
