"use client";

import { mayKeepPage } from "../switch";
import { isOnline } from "./connection";
import { keeper } from "./engine";
import { pagesCache } from "./worker";

/** Moving between pages without a connection (user request 2026-12-31): each opens as the device last kept it. */

/** What the page says over itself: work kept on the device, or why a page does not open. `offline-bar.tsx` shows it. */
export type OfflineNotice = "saved" | "full" | "pageMissing" | "pagePrivate";
export const NOTICE_EVENT = "suc-offline-notice";
export const sayOffline = (notice: OfflineNotice) => { window.dispatchEvent(new CustomEvent<OfflineNotice>(NOTICE_EVENT, { detail: notice })); };

/** Whether pages are opened from the device now. */
export const opensKept = () => !isOnline() && keeper() !== null;

/**
 * Opens a page as it was last shown on this device. One that was never opened here is not left for a screen that says
 * so: the person stays where they are and is told. The page itself comes from `public/sw.js`.
 */
export async function openKept(href: string, replace = false): Promise<void> {
  const url = new URL(href, window.location.href);
  const user = keeper();
  if (!user || url.origin !== window.location.origin) return window.location.assign(url.href);
  const address = new URL(url);
  address.hash = "";
  const cache = await caches.open(pagesCache(user));
  const here = (await cache.match(address.href)) ?? (await cache.match(address.href, { ignoreSearch: true }));
  if (!here) return sayOffline(mayKeepPage(url.pathname) ? "pageMissing" : "pagePrivate");
  if (replace) window.location.replace(url.href);
  else window.location.assign(url.href);
}

/** A press on a link of the app, taken before Next asks a server that does not answer for the page's data. */
export function openLinkKept(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !opensKept()) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
  if (!link || link.hasAttribute("download") || link.hasAttribute("data-server-view") || (link.target && link.target !== "_self")) return;
  const url = new URL(link.href);
  if (url.origin !== window.location.origin || /^\/(api|auth|view)(\/|$)/.test(url.pathname)) return;
  // A place on this same page.
  if (url.hash && url.pathname === window.location.pathname && url.search === window.location.search) return;
  event.preventDefault();
  event.stopPropagation();
  void openKept(url.href);
}
