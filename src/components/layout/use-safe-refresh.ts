"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

const PROBE_URL = "/api/auth/session";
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
    await fetch(PROBE_URL, { method: "HEAD", cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return true;
  } catch {
    return false;
  }
}

type Options = Readonly<{
  /** Off: no timer (for example a past month that never changes). Default on. */
  enabled?: boolean;
  /** Also refresh when the page becomes visible again. Default off. */
  onVisible?: boolean;
  /** Runs the refresh, for example inside a transition. Default: refresh directly. */
  run?: (refresh: () => void) => void;
}>;

/**
 * Quiet periodic `router.refresh()` while the page is visible, skipped while
 * the server cannot be reached, plus one refresh as soon as the connection
 * comes back. Use it for every timed refresh instead of a bare interval.
 */
export function useSafeRefresh(intervalMs: number, { enabled = true, onVisible = false, run }: Options = {}) {
  const router = useRouter();
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);

  useEffect(() => {
    if (!enabled) return;
    let busy = false;
    let active = true;
    const refresh = async () => {
      if (busy || document.visibilityState !== "visible") return;
      busy = true;
      try {
        if (!(await serverReachable()) || !active) return;
        const doRefresh = () => router.refresh();
        if (runRef.current) runRef.current(doRefresh); else doRefresh();
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(refresh, intervalMs);
    const onVisibility = () => { void refresh(); };
    window.addEventListener("online", onVisibility);
    if (onVisible) document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", onVisibility);
      if (onVisible) document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, intervalMs, onVisible, router]);
}
