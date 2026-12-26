"use client";

import { accessPlatform, refusalOf, type AccessPlatform, type DevicePermission, type Refusal } from "./model";

const NAMES: Record<DevicePermission, string> = { location: "geolocation", camera: "camera", microphone: "microphone" };

/** Reading a permission never prompts; null where the browser cannot tell. */
export async function queryPermission(permission: DevicePermission): Promise<PermissionStatus | null> {
  try {
    return await navigator.permissions.query({ name: NAMES[permission] as PermissionName });
  } catch {
    return null;
  }
}

/** Why the browser just refused, so the page either asks again or explains the setting. */
export async function refusalFor(permission: DevicePermission): Promise<Refusal> {
  return refusalOf((await queryPermission(permission))?.state ?? null);
}

/** How long an already allowed permission may hold the next question back (the phone may still ask for the browser itself). */
const NEXT_QUESTION_MS = 8_000;

/**
 * Resolves once the question about `permission` is off the screen, so the next one is asked after it and never
 * together with it: Android shows one permission question at a time and may refuse a second one unseen.
 * `answer` is the request itself. It may take much longer than the question (a first GPS fix), so an allowed
 * permission counts as answered too.
 */
export async function questionAnswered(permission: DevicePermission, answer: Promise<unknown>): Promise<void> {
  const status = await queryPermission(permission);
  let stop = () => {};
  const allowed = new Promise<void>((resolve) => {
    if (!status) return; // The browser cannot tell: only the answer itself counts.
    if (status.state !== "prompt") {
      const timer = window.setTimeout(resolve, NEXT_QUESTION_MS);
      stop = () => window.clearTimeout(timer);
      return;
    }
    const onChange = () => { if (status.state !== "prompt") resolve(); };
    status.addEventListener("change", onChange);
    stop = () => status.removeEventListener("change", onChange);
  });
  await Promise.race([answer.then(() => {}, () => {}), allowed]);
  stop();
}

export function isInstalledApp(): boolean {
  return window.matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui), (display-mode: window-controls-overlay)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function currentPlatform(): AccessPlatform {
  return accessPlatform({ userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints, installed: isInstalledApp() });
}
