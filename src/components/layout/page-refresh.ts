"use client";

import { NOT_NOW } from "@/features/live/task";
import { connectionFailed, isOnline } from "@/features/offline/client/connection";
import { sendingJobs } from "@/features/offline/client/engine";
import { pageIdle } from "./page-idle";

const PROBE_URL = "/api/ping?service";
const PROBE_TIMEOUT_MS = 8_000;

/**
 * Whether the app server answers right now. `navigator.onLine` alone is not
 * enough (it stays true on a captive or dead network), and a failed
 * `router.refresh()` makes Next fall back to a full browser navigation, which
 * offline ends on the browser's error page and stops GPS tracking (QA-GPS-01).
 * The services behind the server must answer too: a page rendered again without them fails, and the page in front of the
 * person was replaced by its error, loaded again and failed again (user report 2026-12-31).
 */
export async function serverReachable(): Promise<boolean> {
  return (await serverVersion()) !== null;
}

/** The version the server runs ("" when it names none); null when it cannot be reached. */
async function serverVersion(): Promise<string | null> {
  // Also while the services behind the server are known not to answer (`connection.ts` asks again by itself).
  if (!isOnline()) return null;
  try {
    const answer = await fetch(PROBE_URL, { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (answer.status < 500) return answer.headers.get("X-App-Version") ?? "";
  } catch {
    // Said below.
  }
  connectionFailed();
  return null;
}

const RELOADED_KEY = "suc:reloaded-version";

const RELOAD_AGAIN_MS = 5 * 60_000;

/** A newer version was deployed since this page was opened. */
const newerVersion = (server: string) => Boolean(process.env.APP_VERSION && server) && server !== process.env.APP_VERSION;

/** Once per version, and not again for a while: on a slow connection the older copy of the page may open again (`public/sw.js`). */
function mayReloadFor(server: string): boolean {
  try {
    const [version, at] = JSON.parse(window.sessionStorage.getItem(RELOADED_KEY) ?? "[]") as [string?, number?];
    if (version === server && Date.now() - (at ?? 0) < RELOAD_AGAIN_MS) return false;
    window.sessionStorage.setItem(RELOADED_KEY, JSON.stringify([server, Date.now()]));
    return true;
  } catch {
    return false;
  }
}

let refreshedAt = 0;

/** When this page was last rendered again, by a timer or a live update: neither repeats the other's work. */
export const pageReadAt = () => refreshedAt;

/**
 * Every refresh the reader did not ask for goes through here: runs `refresh` (a `router.refresh()`) unless the server
 * cannot be reached, and never while something is being filled in or work done without a connection is still on its way
 * (`NOT_NOW`: a `LiveTask` then asks again shortly).
 * `overForms`: only when the page may no longer be shown at all.
 */
export async function refreshPage(refresh: () => void, { overForms = false } = {}): Promise<typeof NOT_NOW | void> {
  const busy = () => !overForms && (!pageIdle() || sendingJobs());
  if (busy()) return NOT_NOW;
  const version = await serverVersion();
  if (version === null) return;
  // A form may have been opened while the server was asked.
  if (busy()) return NOT_NOW;
  // Next would reload the page when the answer arrives, over a form opened meanwhile. Now nothing is open.
  if (newerVersion(version)) {
    if (mayReloadFor(version)) window.location.reload();
    return;
  }
  refreshedAt = Date.now();
  refresh();
}
