"use client";

import { readFaultBasics } from "@/features/faults/actions";
import type { FaultBasics } from "@/features/faults/server";
import { DEFAULT_FAULT_ACTION, type FaultAction, type FaultReportCategory } from "@/features/faults/model";
import { isOnline } from "./connection";
import { readMeta, writeMeta } from "./db";
import { fetchOperationalFeed } from "@/features/notifications/actions";
import { forgetRead, keepFeed } from "./threads";

/** The service worker (`public/sw.js`): opens the prepared pages without a connection. */

const supported = () => typeof navigator !== "undefined" && "serviceWorker" in navigator && window.isSecureContext;
/** The kept pages of an account (`PAGES` in `public/sw.js`). */
export const pagesCache = (userId: string) => `suc-pages-v2:${userId}`;
const preparedKey = (userId: string) => `prepared-v2:${userId}`;
/** Prepared pages are renewed this often while the app is used with a connection. */
const RENEW_MS = 6 * 60 * 60_000;
/** The page in front of the person is kept again at most this often: each time is one more page for the server to make. */
const KEEP_EVERY_MS = 2 * 60_000;

function tell(worker: ServiceWorker, message: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (event: MessageEvent<unknown>) => resolve(event.data);
    worker.postMessage(message, [port2]);
  });
}

async function active(): Promise<ServiceWorker | null> {
  if (!supported()) return null;
  return (await navigator.serviceWorker.ready).active;
}

export type FromCopy = "lost" | "late" | false;
let fromCopy: Promise<FromCopy> | null = null;
/** This page is its kept copy: the connection is known to be lost, or the server was only late. The worker answers once, so the answer is remembered here. */
export function openedFromCopy(): Promise<FromCopy> {
  const worker = supported() ? navigator.serviceWorker.controller : null;
  fromCopy ??= worker ? tell(worker, { type: "fromCopy" }).then((answer) => (answer === "lost" || answer === "late" ? answer : false)) : Promise.resolve(false as const);
  return fromCopy;
}
/** The page was read again from the server. */
export const copyReplaced = () => { fromCopy = Promise.resolve(false); };

/** The page in front of the person failed: whether the device has a copy, which the next loading of this address then opens. */
export async function copyWanted(): Promise<boolean> {
  // Not the page's controller: a forced refresh (Ctrl+Shift+R) has none, and the next loading does.
  const worker = supported() ? (await navigator.serviceWorker.getRegistration("/"))?.active : null;
  return Boolean(worker) && (await tell(worker!, { type: "openCopy", url: window.location.href })) === true;
}

/** Whether this very address, filter included, is kept on the device. */
export async function pageHere(userId: string, href: string): Promise<boolean> {
  const cache = await caches.open(pagesCache(userId));
  return (await cache.match(new URL(href, window.location.origin).href)) !== undefined;
}

let accountTold = "";
/** Starts it for the signed-in account and prepares that account's pages when it is time to. */
export async function startWorker(userId: string, pages: readonly string[]): Promise<void> {
  if (!supported() || !isOnline()) return;
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const worker = await active();
  if (!worker) return;
  if (accountTold !== userId) {
    await tell(worker, { type: "account", id: userId });
    accountTold = userId;
  }
  const version = process.env.APP_VERSION ?? "";
  const last = await readMeta<{ at: number; version: string; pages?: string }>(preparedKey(userId));
  if (last && last.version === version && last.pages === pages.join(" ") && Date.now() - last.at < RENEW_MS) return keepPages([window.location.pathname + window.location.search]);
  await prepareAll(userId, pages);
}

export async function prepareAll(userId: string, pages: readonly string[]): Promise<void> {
  const worker = await active();
  if (!worker || !isOnline()) return;
  const done = await tell(worker, { type: "prepare", paths: [...new Set([window.location.pathname + window.location.search, ...pages])], records: true });
  // The connection was lost half-way: prepared again next time.
  if (done !== true) return;
  await writeMeta(preparedKey(userId), { at: Date.now(), version: process.env.APP_VERSION ?? "", pages: pages.join(" ") });
  const basics = await readFaultBasics(document.documentElement.lang).catch(() => null);
  if (basics) await writeMeta(basicsKey(), basics);
  // The bell opens without a connection too, even if it was never pressed before.
  const feed = await fetchOperationalFeed().catch(() => null);
  if (feed?.ok) await keepFeed(userId, feed.data);
}

const basicsKey = () => `faultBasics:${document.documentElement.lang}`;
/** The fault dialog's choices as last read; null: this device has none yet. */
export async function faultBasicsHere(taskType: string | null): Promise<{ categories: FaultReportCategory[]; action: FaultAction } | null> {
  const basics = await readMeta<FaultBasics>(basicsKey()).catch(() => undefined);
  return basics ? { categories: basics.categories, action: basics.actions[taskType ?? ""] ?? DEFAULT_FAULT_ACTION } : null;
}

const keptAt = new Map<string, number>();
/** Renews the copy of these pages, so the device opens them as they are now. `now`: their data just changed. */
export async function keepPages(paths: readonly string[], now = false): Promise<void> {
  const due = paths.filter((path) => now || Date.now() - (keptAt.get(path) ?? 0) > KEEP_EVERY_MS);
  if (due.length === 0) return;
  due.forEach((path) => keptAt.set(path, Date.now()));
  const worker = await active();
  if (worker) await tell(worker, { type: "prepare", paths: due });
}

/** The account must agree to the terms first: its kept pages go, and are prepared again once it has. Unsent work stays. */
export async function forgetCopies(userId: string): Promise<void> {
  if (typeof caches !== "undefined") await caches.delete(pagesCache(userId));
  if (await readMeta(preparedKey(userId))) await writeMeta(preparedKey(userId), null);
}

/** Signing out: no page of the account stays readable on the device. Unsent work does stay, unseen by others. */
export async function forgetPages(userId: string): Promise<void> {
  await forgetRead(userId).catch(() => {});
  if (!supported() || !navigator.serviceWorker.controller) return;
  accountTold = "";
  await tell(navigator.serviceWorker.controller, { type: "account", id: "" });
}

/** Offline work is off for this account: nothing of it stays behind. */
export async function removeWorker(): Promise<void> {
  if (!supported()) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration) return;
  await registration.unregister();
  for (const name of await caches.keys()) if (name.startsWith("suc-")) await caches.delete(name);
}
