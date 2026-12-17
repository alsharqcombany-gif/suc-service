"use client";

import { useEffect, useState } from "react";
import { fetchNavBadges } from "@/features/navigation/actions";
import type { NavBadges } from "@/features/navigation/model";
import { SUPPORT_SEEN_EVENT } from "@/features/support/model";

/**
 * Sidebar badge counts (user request 2026-12-17), one request for all of a
 * role's badges, kept in step without reloading the page:
 * - every 60 s while the page is visible, and when it becomes visible again;
 * - shared between this browser's tabs (one request per interval);
 * - kept across page changes (each page renders its own sidebar), so badges do
 *   not blink; a result older than `FRESH_MS` is refreshed on arrival;
 * - at once after an action that changes a count (`refreshNavBadges`), and
 *   when the Support page marks tickets seen.
 * Tables are server-only (no browser Realtime on them), so this follows the
 * notifications pulse's pattern rather than adding a subscription.
 */

const REFRESH_MS = 60_000;
const FRESH_MS = 15_000;
const STORAGE_KEY = "suc.nav-badges";
const LOCK_MS = 10_000;
const REFRESH_EVENT = "suc:nav-badges-now";

type Shared = { userId: string; at: number; value?: NavBadges; lockAt?: number };

/** The last result in this tab, for the next page's sidebar. */
let memory: { userId: string; at: number; value: NavBadges } | null = null;

/** Asks the sidebar to recount now (after approving, reviewing, starting a task, ...). */
export function refreshNavBadges() {
  window.dispatchEvent(new Event(REFRESH_EVENT));
}

function readShared(userId: string): Shared | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Shared | null;
    return parsed && parsed.userId === userId ? parsed : null;
  } catch {
    return null;
  }
}

function writeShared(entry: Shared) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Without storage every tab counts on its own.
  }
}

/** The reader's badge counts; null until first loaded (or when not allowed). */
export function useNavBadges(enabled: boolean, userId: string): NavBadges | null {
  const [badges, setBadges] = useState<NavBadges | null>(() => (enabled && memory?.userId === userId ? memory.value : null));
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const apply = (value: NavBadges, at: number) => {
      memory = { userId, at, value };
      if (active) setBadges(value);
    };
    const refresh = (maxAge: number, force = false) => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      const shared = readShared(userId);
      if (!force) {
        const latest = [memory?.userId === userId ? memory : null, shared?.value ? shared : null]
          .reduce<{ at: number; value?: NavBadges } | null>((best, entry) => (entry && (!best || entry.at > best.at) ? entry : best), null);
        if (latest?.value && now - latest.at < maxAge) return apply(latest.value, latest.at);
        // Another tab is counting now: its result arrives through the storage event.
        if (shared?.lockAt && now - shared.lockAt < LOCK_MS) return;
      }
      writeShared({ userId, at: shared?.at ?? 0, value: shared?.value, lockAt: now });
      const restore = () => writeShared({ userId, at: shared?.at ?? 0, value: shared?.value });
      void fetchNavBadges().then((value) => {
        if (!value) return restore();
        const at = Date.now();
        writeShared({ userId, at, value });
        apply(value, at);
      }, restore);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      const shared = readShared(userId);
      if (shared?.value && !shared.lockAt) apply(shared.value, shared.at);
    };
    const onTimer = () => refresh(REFRESH_MS - 1_000);
    const onNow = () => refresh(0, true);
    refresh(FRESH_MS);
    const timer = window.setInterval(onTimer, REFRESH_MS);
    document.addEventListener("visibilitychange", onTimer);
    window.addEventListener(REFRESH_EVENT, onNow);
    window.addEventListener(SUPPORT_SEEN_EVENT, onNow);
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onTimer);
      window.removeEventListener(REFRESH_EVENT, onNow);
      window.removeEventListener(SUPPORT_SEEN_EVENT, onNow);
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, userId]);
  return badges;
}
