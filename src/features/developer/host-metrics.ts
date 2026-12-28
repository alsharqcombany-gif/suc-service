/**
 * The database server's processor, memory and disk, from the project's own metrics page on Supabase (Prometheus text,
 * the same secret key as the app; user request 2026-12-28). Pure: admin.ts fetches the text, server.ts keeps the
 * previous reading, health.ts judges the result.
 */
export type HostSample = Readonly<{ at: number; cores: number; cpuIdle: number; cpuTotal: number; load1: number; load5: number; memoryTotal: number; memoryAvailable: number; diskTotal: number; diskAvailable: number }>;

/** Shares are 0 to 1. `cpuSustained`: the average load of the last five minutes, per core, so one short peak is not taken for an overload. */
export type HostUsage = Readonly<{ cpu: number; cpuSustained: number; cores: number; memoryUsed: number; memoryTotal: number; diskUsed: number; diskTotal: number }>;

const LINE = /^(node_[a-zA-Z0-9_]+)(?:\{([^}]*)\})? (\S+)/;

/** Null when any figure is missing: a part is never filled in. */
export function parseHostMetrics(text: string): HostSample | null {
  const single: Record<string, number> = {};
  const cores = new Set<string>();
  let cpuIdle = 0;
  let cpuTotal = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith("node_")) continue;
    const match = LINE.exec(line);
    if (!match) continue;
    const [, name, labels = "", raw] = match;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    if (name === "node_cpu_seconds_total") {
      const mode = /(?:^|,)mode="([^"]*)"/.exec(labels)?.[1];
      cores.add(/(?:^|,)cpu="([^"]*)"/.exec(labels)?.[1] ?? "");
      cpuTotal += value;
      // Waiting for the disk is not work of the processor.
      if (mode === "idle" || mode === "iowait") cpuIdle += value;
    } else if (name === "node_filesystem_size_bytes" || name === "node_filesystem_avail_bytes") {
      // The database's own disk; the system's disk is Supabase's to look after.
      if (labels.includes('mountpoint="/data"')) single[name] = value;
    } else {
      single[name] = value;
    }
  }
  const sample = {
    at: single.node_time_seconds, cores: cores.size, cpuIdle, cpuTotal, load1: single.node_load1, load5: single.node_load5,
    memoryTotal: single.node_memory_MemTotal_bytes, memoryAvailable: single.node_memory_MemAvailable_bytes,
    diskTotal: single.node_filesystem_size_bytes, diskAvailable: single.node_filesystem_avail_bytes,
  };
  const complete = Object.values(sample).every((value) => Number.isFinite(value));
  return complete && sample.cores > 0 && sample.memoryTotal > 0 && sample.diskTotal > 0 ? sample : null;
}

/** Older than this, the average since the last reading says nothing about now. */
const PREVIOUS_MAX_SECONDS = 15 * 60;
const share = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The processor counts seconds since it started, so its use is the difference between two readings. Without a usable
 * earlier one (first check, long pause, restarted server) the load of the last minute per core stands in for it.
 */
export function hostUsage(sample: HostSample, previous: HostSample | null): HostUsage {
  const elapsed = previous ? sample.at - previous.at : 0;
  const worked = previous ? sample.cpuTotal - previous.cpuTotal : 0;
  const idle = previous ? sample.cpuIdle - previous.cpuIdle : 0;
  const usable = elapsed >= 5 && elapsed <= PREVIOUS_MAX_SECONDS && worked > 0 && idle >= 0;
  return {
    cpu: share(usable ? 1 - idle / worked : sample.load1 / sample.cores),
    cpuSustained: share(sample.load5 / sample.cores),
    cores: sample.cores,
    memoryUsed: Math.max(0, sample.memoryTotal - sample.memoryAvailable), memoryTotal: sample.memoryTotal,
    diskUsed: Math.max(0, sample.diskTotal - sample.diskAvailable), diskTotal: sample.diskTotal,
  };
}
