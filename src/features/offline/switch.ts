/**
 * Which roles `OFFLINE_MODE` switches offline work on for. Anything it does not understand is off.
 * `drain` ends offline work without losing any: nothing new is kept on devices, but they still send what they hold.
 */
export function offlineRoles(value: string | undefined): (role: string | null) => boolean {
  if (isDraining(value)) return () => false;
  const list = (value ?? "").toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
  if (list.length === 1 && list[0] === "on") return (role) => role !== null;
  if (list.length === 0 || list.includes("off")) return () => false;
  return (role) => role !== null && list.includes(role);
}

export const isDraining = (value: string | undefined): boolean => value?.trim().toLowerCase() === "drain";

/** Pages with secrets or other people's private data are never kept on the device, whoever opens them. */
const NEVER_KEPT = [/^\/view(\/|$)/, /^\/(login|register|forgot|reset|recover|auth)/, /accounts/, /vault/, /activity|audit|logs?($|\/)/, /settings/, /security/, /password/, /users?($|\/)/, /system/];

/** Whether the document of this address may be kept for opening without a connection. */
export function mayKeepPage(path: string): boolean {
  return !NEVER_KEPT.some((pattern) => pattern.test(path));
}

/** Set by the proxy on a page that may be kept; its value is the account the page belongs to. */
export const OFFLINE_PAGE_HEADER = "X-Offline-Page";

/** Pages prepared for each role before the connection is lost, the most needed first. */
const PREPARED: Readonly<Record<string, readonly string[]>> = {
  worker: ["/", "/work", "/trips", "/excellence", "/communications", "/notifications", "/account/sync", "/support", "/account/profile"],
  carwash: ["/", "/work", "/communications", "/notifications", "/account/sync", "/support", "/account/profile"],
  driver: ["/", "/trips", "/communications", "/notifications", "/account/sync", "/support", "/account/profile"],
  supervisor: ["/", "/maintenance-cards", "/trips", "/bank-account", "/inventory", "/workshops", "/communications", "/notifications", "/account/sync", "/support", "/account/profile"],
  followup: ["/", "/vehicles", "/worker-evaluation", "/trips", "/maintenance-centers", "/communications", "/notifications", "/saved", "/account/sync", "/support", "/account/profile"],
  applications: ["/", "/drivers", "/trips", "/communications", "/notifications", "/account/sync", "/support", "/account/profile"],
  admin: ["/", "/branches", "/trips", "/communications", "/notifications", "/reports", "/excellence", "/saved", "/account/sync", "/support", "/account/profile"],
  developer: ["/", "/account/sync"],
};
export const preparedPages = (role: string | null): readonly string[] => PREPARED[role ?? ""] ?? ["/", "/account/sync"];
