"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { concerns, type LiveArea, type LiveSignal } from "@/features/live/model";
import { LiveTask, type LiveEnv, type LiveState } from "@/features/live/task";
import { liveState, onLive } from "./live-connection";
import { pageReadAt, refreshPage } from "./page-refresh";

/** React side of the live updates: `LiveTask` (when to read) on the tab's connection (`live-connection.ts`). */

export function browserLiveEnv(state: () => LiveState = liveState): LiveEnv {
  return {
    now: () => Date.now(),
    setTimeout: (run, ms) => window.setTimeout(run, ms),
    clearTimeout: (timer) => window.clearTimeout(timer as number | undefined),
    random: Math.random,
    visible: () => document.visibilityState === "visible",
    state,
  };
}

type Options = Readonly<{
  /** Off: no timer and no updates. */
  enabled?: boolean;
  /** Which changes in `areas` concern the reader. Default: all. */
  match?: (signal: LiveSignal) => boolean;
  minGapMs?: number;
  wideGapMs?: number;
  /** Timer while the live connection is down, and while it is up. null: none. */
  baseMs?: number | null;
  liveMs?: number | null;
  ready?: () => boolean;
  freshAt?: () => number;
  /** Nothing is loaded yet: read at once. Default: the page was rendered with its data. */
  immediate?: boolean;
}>;

/** Runs `run` when something in `areas` changed, and on a timer (see `LiveTask`). `signals`: what changed; null: read everything. */
export function useLiveUpdates(
  areas: readonly LiveArea[],
  run: (signals: readonly LiveSignal[] | null) => void | Promise<unknown>,
  options: Options = {},
) {
  const { enabled = true, minGapMs = 500, wideGapMs, baseMs = null, liveMs = null, immediate = false } = options;
  const latest = useRef({ run, options });
  useEffect(() => { latest.current = { run, options }; });
  const key = areas.join(" ");

  useEffect(() => {
    if (!enabled) return;
    const wanted = new Set(key.split(" "));
    const task = new LiveTask(browserLiveEnv(), {
      wants: (signal) => wanted.has(signal.area) && (latest.current.options.match?.(signal) ?? true),
      run: (signals) => latest.current.run(signals),
      minGapMs,
      wideGapMs,
      baseMs,
      liveMs,
      ready: () => latest.current.options.ready?.() ?? true,
      freshAt: () => latest.current.options.freshAt?.() ?? 0,
    }, immediate ? null : Date.now());
    const update = () => task.update();
    const stop = onLive({ signal: (signal) => { if (signal || key) task.signal(signal); }, update });
    document.addEventListener("visibilitychange", update);
    task.update();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", update);
      task.stop();
    };
  }, [enabled, key, minGapMs, wideGapMs, baseMs, liveMs, immediate]);
}

/** Nothing is being filled in: a refresh could restart a form that follows its record's version. */
function pageIdle(): boolean {
  if (document.querySelector('dialog[open], [aria-modal="true"]')) return false;
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return true;
  if (field.isContentEditable) return false;
  if (field.closest("form") && field.matches("input, textarea, select")) return false;
  return !field.matches("textarea");
}

const RECORD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** One's own changes show at once; changes across the fleet render an overview at most this often. */
const PAGE_GAP_MS = 1_500;
const PAGE_WIDE_GAP_MS = 10_000;

const OWN_ACCOUNT: readonly LiveArea[] = ["accounts"];

/**
 * Renders the current page again with the server's data when something it shows (`areas`) changed.
 * A page about one record (its id is in the address) ignores changes to other records.
 */
export function useLivePage(areas: readonly LiveArea[]) {
  const router = useRouter();
  const path = usePathname();
  useLiveUpdates(areas, () => refreshPage(() => router.refresh()), {
    enabled: areas.length > 0,
    match: (signal) => concerns(signal, path.toLowerCase().match(RECORD_ID) ?? []),
    minGapMs: PAGE_GAP_MS,
    wideGapMs: PAGE_WIDE_GAP_MS,
    freshAt: pageReadAt,
    ready: pageIdle,
  });
  // The reader's own account was suspended or closed (2026-12-24): rendering again leads to sign-in at once,
  // even over an open form. The server already refuses everything; this only clears the screen left open.
  useLiveUpdates(OWN_ACCOUNT, () => refreshPage(() => router.refresh()), { match: (signal) => !signal.wide, minGapMs: 0 });
}
