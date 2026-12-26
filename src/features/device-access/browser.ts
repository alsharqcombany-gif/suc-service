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

export function isInstalledApp(): boolean {
  return window.matchMedia("(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui), (display-mode: window-controls-overlay)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function currentPlatform(): AccessPlatform {
  return accessPlatform({ userAgent: navigator.userAgent, touchPoints: navigator.maxTouchPoints, installed: isInstalledApp() });
}
