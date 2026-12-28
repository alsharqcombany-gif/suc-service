import { test } from "node:test";
import assert from "node:assert/strict";
import { hostUsage, parseHostMetrics } from "./host-metrics";

const label = 'supabase_project_ref="abc",service_type="db"';
const page = (cpu: { idle: number; user: number; iowait?: number }, at = 1000, load = [0.5, 0.4]) => [
  "# HELP node_load1 1m load average.", "# TYPE node_load1 gauge",
  ...["0", "1"].flatMap((core) => [`node_cpu_seconds_total{${label},cpu="${core}",mode="idle"} ${cpu.idle}`, `node_cpu_seconds_total{${label},cpu="${core}",mode="iowait"} ${cpu.iowait ?? 0}`, `node_cpu_seconds_total{${label},cpu="${core}",mode="user"} ${cpu.user}`]),
  `node_load1{${label}} ${load[0]}`, `node_load5{${label}} ${load[1]}`, `node_time_seconds{${label}} ${at}`,
  `node_memory_MemTotal_bytes{${label}} 9.48129792e+08`, `node_memory_MemAvailable_bytes{${label}} 5.18578176e+08`,
  `node_filesystem_size_bytes{${label},device="/dev/a",mountpoint="/"} 1.0e+10`, `node_filesystem_avail_bytes{${label},device="/dev/a",mountpoint="/"} 1`,
  `node_filesystem_size_bytes{${label},device="/dev/b",mountpoint="/data"} 2.0e+09`, `node_filesystem_avail_bytes{${label},device="/dev/b",mountpoint="/data"} 1.5e+09`,
  `pg_up{${label}} 1`,
].join("\n");

test("memory and the database's own disk are read from the metrics page", () => {
  const usage = hostUsage(parseHostMetrics(page({ idle: 100, user: 10 }))!, null);
  assert.equal(usage.cores, 2);
  assert.equal(usage.memoryUsed, 948129792 - 518578176);
  assert.deepEqual([usage.diskUsed, usage.diskTotal], [5e8, 2e9]);
});

test("processor use is the difference between two readings; waiting for the disk is not use", () => {
  const before = parseHostMetrics(page({ idle: 100, user: 10 }, 1000))!;
  const after = parseHostMetrics(page({ idle: 130, user: 25, iowait: 15 }, 1060))!;
  assert.equal(hostUsage(after, before).cpu, 0.25);
});

test("without a usable earlier reading the load per core stands in", () => {
  const now = parseHostMetrics(page({ idle: 130, user: 40 }, 1060))!;
  const at = (seconds: number, idle = 100) => parseHostMetrics(page({ idle, user: 10 }, seconds))!;
  for (const previous of [null, at(1060), at(1), at(1000, 9000)]) assert.equal(hostUsage(now, previous).cpu, 0.25);
  assert.equal(hostUsage(parseHostMetrics(page({ idle: 1, user: 1 }, 1, [9, 9]))!, null).cpu, 1);
});

test("an incomplete page is not read at all", () => {
  assert.equal(parseHostMetrics(""), null);
  assert.equal(parseHostMetrics("<html>error</html>"), null);
  assert.equal(parseHostMetrics(page({ idle: 1, user: 1 }).replace(/node_memory_MemAvailable.*/, "")), null);
  assert.equal(parseHostMetrics(page({ idle: 1, user: 1 }).replaceAll("/data", "/other")), null);
});
