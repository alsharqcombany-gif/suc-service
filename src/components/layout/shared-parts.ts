"use client";

import { staleParts, withParts, type PartsRecord } from "@/features/live/parts";
import { pageIdle } from "./page-idle";

/**
 * Counts shown on every page (notification pulse, sidebar badges), read once
 * for all of this browser's tabs. Each part is read only when a change made it
 * stale; windows that hear the same change take turns (Web Locks), and the
 * second finds the first one's answer. Where locks do not exist (plain http on
 * another host than localhost) each tab reads for itself.
 */
export type SharedParts<V> = Readonly<{
  /** The last value known here, whatever its age. */
  peek: (userId: string) => V | null;
  /** The last value known to this browser, whatever its age: for when nothing newer can be read. */
  last: (userId: string) => V | null;
  /** The value with `parts` read since `since` (ms), from another tab when it has them. null: could not be read. */
  read: (userId: string, parts: readonly string[], since: number) => Promise<V | null>;
  /** Another tab read a newer value. Returns the unsubscribe. */
  onOther: (userId: string, listener: (value: V) => void) => () => void;
}>;

export function sharedParts<V>(options: Readonly<{
  key: string;
  parts: readonly string[];
  fetch: (parts: readonly string[]) => Promise<V | null>;
  /** `previous` with `parts` replaced by `next`'s. */
  merge: (previous: V, next: V, parts: readonly string[]) => V;
}>): SharedParts<V> {
  let memory: PartsRecord<V> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const load = (userId: string): PartsRecord<V> | null => {
    let stored: PartsRecord<V> | null = null;
    try {
      stored = JSON.parse(window.localStorage.getItem(options.key) ?? "null") as PartsRecord<V> | null;
    } catch {
      // Storage unavailable: this tab's own copy only.
    }
    const known = [memory, stored].filter((record): record is PartsRecord<V> => record?.userId === userId && typeof record.at === "object" && record.at !== null);
    return known.sort((a, b) => Math.max(...Object.values(b.at)) - Math.max(...Object.values(a.at)))[0] ?? null;
  };

  const readNow = async (userId: string, parts: readonly string[], since: number): Promise<V | null> => {
    const known = load(userId);
    const stale = known ? staleParts(known, parts, since) : [...options.parts];
    if (known && stale.length === 0) {
      memory = known;
      return known.value;
    }
    const startedAt = Date.now();
    const next = await options.fetch(stale).catch(() => null);
    if (next === null) return null;
    memory = withParts(known, userId, known ? options.merge(known.value, next, stale) : next, stale, startedAt);
    try {
      window.localStorage.setItem(options.key, JSON.stringify(memory));
    } catch {
      // See above.
    }
    return memory.value;
  };

  return {
    peek: (userId) => (memory?.userId === userId ? memory.value : null),
    last: (userId) => load(userId)?.value ?? null,
    read: (userId, parts, since) => {
      const run = () => readNow(userId, parts, since);
      const locked = async (): Promise<V | null> => (navigator.locks ? await navigator.locks.request(options.key, run) : run());
      const result = queue.then(locked, locked);
      queue = result.catch(() => undefined);
      return result;
    },
    onOther: (userId, listener) => {
      const onStorage = (event: StorageEvent) => {
        if (event.key !== options.key || document.visibilityState !== "visible") return;
        const value = load(userId)?.value;
        if (value) listener(value);
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
  };
}

/** The server refused a read because the account has not agreed to the terms. */
export const TERMS_EVENT = "suc-terms";

/** GET of a JSON `{ value }` answer; null when refused or failed. */
export async function fetchValue<V>(path: string): Promise<V | null> {
  const response = await fetch(path, { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
  // The system was closed for maintenance: the page is loaded again, and the server answers with the notice. Never over
  // something being filled in (2026-12-29): the next read asks again, and what was typed can be sent once it is open.
  if (response.status === 503 && ((await response.json().catch(() => null)) as { error?: string } | null)?.error === "maintenance") {
    if (pageIdle()) window.location.reload();
    return null;
  }
  // The terms must be agreed to first (`terms-watch.tsx`).
  if (response.status === 403 && ((await response.json().catch(() => null)) as { error?: string } | null)?.error === "terms") {
    window.dispatchEvent(new Event(TERMS_EVENT));
    return null;
  }
  return response.ok ? ((await response.json()) as { value: V | null }).value : null;
}
