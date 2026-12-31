"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { defaultLocale, getDirection, isLocale, type Locale } from "@/i18n/config";
import { checkConnection, isOnline, onConnection } from "@/features/offline/client/connection";
import { copyWanted } from "@/features/offline/client/worker";
import { STATUS_TEXT } from "@/i18n/status-text";

function useStatusLocale(): Locale {
  const locale = useParams<{ locale?: string }>()?.locale;
  return typeof locale === "string" && isLocale(locale) ? locale : defaultLocale;
}

const COPY_KEY = "suc-copy-opened";
const COPY_AGAIN_MS = 30_000;
/** Whether the copy of this page was not opened a moment ago already. */
function firstCopy(): boolean {
  try {
    const [address, at] = JSON.parse(window.sessionStorage.getItem(COPY_KEY) ?? "[]") as [string?, number?];
    if (address === window.location.href && Date.now() - (at ?? 0) < COPY_AGAIN_MS) return false;
    window.sessionStorage.setItem(COPY_KEY, JSON.stringify([window.location.href, Date.now()]));
    return true;
  } catch {
    // Nowhere to remember it: never in a loop.
    return false;
  }
}

const OUTLINE_MS = 2_500;
/**
 * The server began the page and its data does not come: asked once whether the connection is gone. Then the device's copy
 * is opened, instead of an outline until the server gives up.
 */
function useCopyWhenLost() {
  useEffect(() => {
    let ended = false;
    const timer = window.setTimeout(async () => {
      if (!document.querySelector(".page-loading") || await checkConnection() || ended || !firstCopy()) return;
      if (await copyWanted().catch(() => false) && !ended) window.location.reload();
    }, OUTLINE_MS);
    return () => { ended = true; window.clearTimeout(timer); };
  }, []);
}

/** The same for a page being opened by the browser itself: its outline is not alive until its content has come. In the layout. */
export function OutlineWatch() {
  useCopyWhenLost();
  return null;
}

/**
 * Shown instead of a page that failed (`error.tsx`): what happened, "Try again", and the way home. When it failed only
 * because there is no connection (user report 2026-12-28), the device's copy of the page is opened instead; without a
 * copy, the page is tried again by itself when the connection returns. The copy is opened once: a page that fails again
 * right after says so instead of loading over and over (user report 2026-12-31).
 */
export function PageError({ error, retry }: Readonly<{ error: unknown; retry: () => void }>) {
  const locale = useStatusLocale();
  const text = STATUS_TEXT[locale];
  // The server log holds the cause under this number; the browser never receives the message itself.
  const digest = error && typeof error === "object" && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  useEffect(() => { console.error(error); }, [error]);
  const [checking, setChecking] = useState(true);
  const again = useRef(retry);
  useEffect(() => { again.current = retry; }, [retry]);
  useEffect(() => {
    let ended = false;
    let stop: (() => void) | undefined;
    void (async () => {
      const connected = isOnline() && await checkConnection();
      if (!connected && !ended && firstCopy() && await copyWanted().catch(() => false)) return window.location.reload();
      if (ended) return;
      setChecking(false);
      if (!connected) stop = onConnection((online) => { if (online) again.current(); });
    })();
    return () => { ended = true; stop?.(); };
  }, []);
  if (checking) return <div className="suc-ds page-status" role="status" aria-busy="true" lang={locale} dir={getDirection(locale)}><p>{text.loading}</p></div>;
  return (
    <div className="suc-ds page-status" lang={locale} dir={getDirection(locale)}>
      <main className="page-status-card" role="alert">
        <h1>{text.title}</h1>
        <p>{text.description}</p>
        <div className="page-status-actions">
          <button type="button" className="btn primary" onClick={() => retry()}>{text.retry}</button>
          {/* A full load on purpose: it starts clean after a failure. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="btn secondary" href="/">{text.home}</a>
        </div>
        {digest ? <small>{text.code}: <bdi>{digest}</bdi></small> : null}
      </main>
    </div>
  );
}

/**
 * The page's outline while the server reads its data (`loading.tsx`). Only for sections whose accounts are not
 * tracked: a Supervisor's, Worker's or Driver's page itself holds the GPS and camera session (`FieldAccessProvider`),
 * and replacing it with an outline would pause them until the next page is ready.
 */
export function PageLoading() {
  const text = STATUS_TEXT[useStatusLocale()];
  useCopyWhenLost();
  return (
    <div className="suc-ds page-loading" role="status" aria-busy="true">
      <span className="sr-only">{text.loading}</span>
      <div className="mobile-topbar" aria-hidden="true" />
      <div className="sidebar" aria-hidden="true" />
      <div className="workspace" aria-hidden="true">
        <main>
          <i className="page-loading-title" />
          <div className="page-loading-tiles"><i /><i /><i /><i /></div>
          <i className="page-loading-card" />
          <i className="page-loading-card" />
        </main>
      </div>
    </div>
  );
}
