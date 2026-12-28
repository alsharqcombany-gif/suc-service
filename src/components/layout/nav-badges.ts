"use client";

import { useEffect, useState } from "react";
import { lastChangeAt, liveState } from "@/components/layout/live-connection";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { fetchValue, sharedParts } from "@/components/layout/shared-parts";
import { BADGE_AREAS, badgesOf, NAV_BADGE_KEYS, type NavBadges } from "@/features/navigation/model";
import { SUPPORT_SEEN_EVENT } from "@/features/support/model";
import type { SystemRoleKey } from "@/lib/roles";

/**
 * Sidebar badge counts (user request 2026-12-17), kept in step without
 * reloading the page:
 * - at once when a change is announced (live updates, 2026-12-21), and then
 *   only the badges that change can move;
 * - on a timer: every 60 s without a live connection, else every 3 minutes for
 *   what only time changes (a card past its due date);
 * - one read for all of this browser's tabs, kept across page changes (each
 *   page renders its own sidebar), so a new page reads nothing and badges do
 *   not blink;
 * - at once after an action that changes a count (`refreshNavBadges`), and
 *   when the Support page marks tickets seen.
 */

const REFRESH_MS = 60_000;
const LIVE_MS = 180_000;
/** Without a live connection, a count older than this is read again when a page opens. */
const FRESH_MS = 15_000;
const REFRESH_EVENT = "suc:nav-badges-now";

const store = sharedParts<NavBadges>({
  key: "suc.nav-badges.v2",
  parts: NAV_BADGE_KEYS,
  fetch: (keys) => fetchValue(keys.length === NAV_BADGE_KEYS.length ? "/api/live/badges" : `/api/live/badges?keys=${keys.join(",")}`),
  merge: (previous, next) => ({ ...previous, ...next }),
});

/** Asks the sidebar to recount now (after approving, reviewing, starting a task, ...). */
export function refreshNavBadges() {
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

/** The reader's badge counts; null until first loaded (or when not allowed). */
export function useNavBadges(enabled: boolean, userId: string, role: SystemRoleKey | null): NavBadges | null {
  const [badges, setBadges] = useState<NavBadges | null>(() => (enabled ? store.peek(userId) : null));
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const apply = (value: NavBadges | null) => { if (active && value) setBadges(value); };
    const read = (keys: readonly string[]) => { if (document.visibilityState === "visible") void store.read(userId, keys, Date.now()).then(apply); };
    const onNow = () => read(badgesOf(role, null));
    const onSupport = () => read(["support"]);
    window.addEventListener(REFRESH_EVENT, onNow);
    window.addEventListener(SUPPORT_SEEN_EVENT, onSupport);
    const stopOther = store.onOther(userId, apply);
    return () => {
      active = false;
      window.removeEventListener(REFRESH_EVENT, onNow);
      window.removeEventListener(SUPPORT_SEEN_EVENT, onSupport);
      stopOther();
    };
  }, [enabled, userId, role]);

  useLiveUpdates(BADGE_AREAS, async (signals) => {
    const since = signals ? lastChangeAt(signals.map((signal) => signal.area))
      : Math.max(Date.now() - (liveState() === "live" ? LIVE_MS - 1_000 : FRESH_MS), lastChangeAt(BADGE_AREAS));
    const value = await store.read(userId, badgesOf(role, signals), since) ?? store.last(userId);
    if (value) setBadges(value);
  }, {
    enabled,
    immediate: true,
    baseMs: REFRESH_MS,
    liveMs: LIVE_MS,
    minGapMs: 1_000,
    wideGapMs: 5_000,
    match: (signal) => badgesOf(role, [signal]).length > 0,
  });
  return badges;
}
