"use client";

import { useEffect } from "react";
import { useRouter } from "@/components/offline/router";
import { useOffline } from "@/components/offline/offline-provider";
import { LiveTask } from "@/features/live/task";
import { liveState, onLive } from "./live-connection";
import { browserLiveEnv } from "./live-updates";
import { pageReadAt, refreshPage } from "./page-refresh";

/** The refresh a person presses: says so when there is no connection to read from. `run`: the button's transition. */
export function useRefreshButton(run: (refresh: () => void) => void): () => void {
  const router = useRouter();
  const offline = useOffline();
  return () => (offline && !offline.state.online ? offline.needsConnection() : run(() => router.refresh()));
}

type Options = Readonly<{
  /** Off: no timer (for example a past month that never changes). Default on. */
  enabled?: boolean;
  /**
   * Whether live updates announce the page's changes (`livePageAreas`): the timer then slows down while
   * the live connection is up. False for what no signal announces: positions, and the month's figures.
   */
  live?: boolean;
  /** Runs the refresh, for example inside a transition. Default: refresh directly. */
  run?: (refresh: () => void) => void;
}>;

/** With a live connection, a page's timer only covers what no signal announces (a deadline passing). */
const slower = (intervalMs: number) => Math.min(Math.max(intervalMs * 4, 120_000), 300_000);

/**
 * Quiet periodic `router.refresh()` while the page is visible, skipped while
 * the server cannot be reached or a form is being filled in, plus one refresh as soon as the connection
 * comes back. Use it for every timed refresh instead of a bare interval.
 */
export function useSafeRefresh(intervalMs: number, { enabled = true, live = true, run }: Options = {}) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => refreshPage(() => { if (run) run(() => router.refresh()); else router.refresh(); });
    const task = new LiveTask(browserLiveEnv(live ? liveState : () => "down"), {
      wants: () => false,
      run: refresh,
      minGapMs: 1_000,
      baseMs: intervalMs,
      liveMs: slower(intervalMs),
      freshAt: pageReadAt,
    }, Date.now());
    const update = () => task.update();
    // Back online: at once. (A restored live connection announces what was missed by itself.)
    const online = () => { if (!live || liveState() !== "live") task.signal(null); };
    const stop = onLive({ signal: () => undefined, update });
    task.update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("online", online);
    return () => {
      stop();
      task.stop();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("online", online);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `run` is a stable transition starter
  }, [enabled, intervalMs, live, router]);
}
