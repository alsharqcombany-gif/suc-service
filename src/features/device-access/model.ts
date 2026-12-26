/**
 * Asking the browser for Location, the Camera or the Microphone (user request 2026-12-26).
 * The browser decides whether its question appears: once a permission is blocked no page can ask again,
 * so the person needs the steps for the device they hold. An installed app has no address bar, so its
 * steps differ from the browser's.
 */
export type DevicePermission = "location" | "camera" | "microphone";

export const ACCESS_PLATFORMS = ["androidApp", "androidBrowser", "iphoneApp", "iphoneBrowser", "desktopApp", "desktopBrowser"] as const;
export type AccessPlatform = (typeof ACCESS_PLATFORMS)[number];

/** Which steps to show. An iPad presents itself as a Mac, but has a touch screen. */
export function accessPlatform(device: Readonly<{ userAgent: string; touchPoints: number; installed: boolean }>): AccessPlatform {
  const { userAgent, touchPoints, installed } = device;
  if (/android/i.test(userAgent)) return installed ? "androidApp" : "androidBrowser";
  if (/iphone|ipad|ipod/i.test(userAgent) || (/macintosh/i.test(userAgent) && touchPoints > 1)) return installed ? "iphoneApp" : "iphoneBrowser";
  return installed ? "desktopApp" : "desktopBrowser";
}

/**
 * After the browser refused: `ask`, its question was closed without an answer and can be shown again;
 * `blocked`, it will not ask again until the person changes the setting; `device`, the site is allowed
 * but the phone or computer refuses the browser itself.
 */
export type Refusal = "ask" | "blocked" | "device";

/** `state`: the permission as the browser reports it after refusing; null where it cannot tell. */
export function refusalOf(state: PermissionState | null): Refusal {
  return state === "prompt" ? "ask" : state === "granted" ? "device" : "blocked";
}
