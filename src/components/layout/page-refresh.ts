"use client";

const PROBE_URL = "/api/ping";
const PROBE_TIMEOUT_MS = 8_000;

/**
 * Whether the app server answers right now. `navigator.onLine` alone is not
 * enough (it stays true on a captive or dead network), and a failed
 * `router.refresh()` makes Next fall back to a full browser navigation, which
 * offline ends on the browser's error page and stops GPS tracking (QA-GPS-01).
 * Any HTTP answer counts as reachable; only a network failure or timeout does not.
 */
export async function serverReachable(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    await fetch(PROBE_URL, { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return true;
  } catch {
    return false;
  }
}

let refreshedAt = 0;

/** When this page was last rendered again, by a timer or a live update: neither repeats the other's work. */
export const pageReadAt = () => refreshedAt;

/** Runs `refresh` (a `router.refresh()`) unless the server cannot be reached. */
export async function refreshPage(refresh: () => void): Promise<void> {
  if (!(await serverReachable())) return;
  refreshedAt = Date.now();
  refresh();
}
