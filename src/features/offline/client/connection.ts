"use client";

/**
 * Whether the app's server answers. The browser's own word is taken for "no connection"; its "yes" also covers a
 * network without internet, so a failed request counts as offline until something gets through again.
 * Nothing is asked while the connection works: only after a failure, and then less and less often. The question is
 * then whether the services behind the server answer too: without them it can neither make a page nor store anything.
 */

const PROBE_TIMEOUT_MS = 8_000;
const FIRST_PROBE_MS = 4_000;
const MAX_PROBE_MS = 60_000;

let reachable = true;
let probeTimer: ReturnType<typeof setTimeout> | undefined;
let wait = FIRST_PROBE_MS;
const listeners = new Set<(online: boolean) => void>();
const browserOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;

export const isOnline = () => reachable && browserOnline();

export function onConnection(listener: (online: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function change(next: boolean, before: boolean) {
  reachable = next;
  if (isOnline() !== before) listeners.forEach((listener) => listener(isOnline()));
}

/** A request got an answer. */
export function connectionWorks() {
  const before = isOnline();
  clearTimeout(probeTimer);
  wait = FIRST_PROBE_MS;
  change(true, before);
}

/** A request got none. */
export function connectionFailed() {
  const before = isOnline();
  change(false, before);
  probeLater();
}

function probeLater() {
  clearTimeout(probeTimer);
  // The browser says when a missing network returns; asking is for one that is there and does not work.
  if (!browserOnline()) return;
  probeTimer = setTimeout(() => { void checkConnection(); }, wait);
  wait = Math.min(wait * 2, MAX_PROBE_MS);
}

/** Asks the server now. */
export async function checkConnection(): Promise<boolean> {
  if (!browserOnline()) {
    connectionFailed();
    return false;
  }
  try {
    const answer = await fetch("/api/ping?service", { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (answer.status >= 500) throw new Error("unavailable");
    connectionWorks();
    return true;
  } catch {
    connectionFailed();
    return false;
  }
}

/** Follows the browser's events; returns what stops it. */
export function watchConnection(): () => void {
  let last = isOnline();
  const lost = () => { clearTimeout(probeTimer); if (last) { last = false; listeners.forEach((listener) => listener(false)); } };
  const back = () => { wait = FIRST_PROBE_MS; reachable = false; void checkConnection(); };
  const track = onConnection((online) => { last = online; });
  const visible = () => { if (document.visibilityState === "visible" && !isOnline()) back(); };
  window.addEventListener("offline", lost);
  window.addEventListener("online", back);
  document.addEventListener("visibilitychange", visible);
  return () => {
    track();
    clearTimeout(probeTimer);
    window.removeEventListener("offline", lost);
    window.removeEventListener("online", back);
    document.removeEventListener("visibilitychange", visible);
  };
}
