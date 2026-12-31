"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useRouter } from "@/components/offline/router";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill } from "@/components/fleet/format";
import { refreshPage } from "@/components/layout/page-refresh";
import { NOT_NOW } from "@/features/live/task";
import { getOfflineState, getServerOfflineState, onApplied, saveOps, sendingJobs, startOffline, subscribeOffline, type OfflineState, type SaveOptions, type SaveResult } from "@/features/offline/client/engine";
import type { NewOp, Owner } from "@/features/offline/client/db";
import { checkConnection, connectionFailed, isOnline, onConnection } from "@/features/offline/client/connection";
import { NOTICE_EVENT, openLinkKept, type OfflineNotice } from "@/features/offline/client/navigate";
import { forgetPages, keepPages, copyReplaced, openedFromCopy, removeWorker, startWorker } from "@/features/offline/client/worker";
import { countOps } from "@/features/offline/model";
import type { OfflineMessages } from "@/i18n/types";

/** What the server tells a page about offline work; null: it is off for the account, and everything is as it was. */
export type OfflineSetup = Readonly<{
  mode: "on" | "drain";
  owner: Owner;
  /** Pages to prepare for this role. */
  pages: readonly string[];
  /** When the server read the data of this page: anything recorded here and applied later is shown over it. */
  dataAt: number;
}>;

type OfflineContext = Readonly<{
  /** New work may be kept on the device. */
  on: boolean;
  userId: string;
  dataAt: number;
  copy: OfflineMessages;
  state: OfflineState;
  save: (items: readonly NewOp[], options?: SaveOptions) => Promise<SaveResult>;
  /** What a step the person just took has to say: it needs the server, it was kept here, or its page is not here. */
  notice: OfflineNotice | "live" | null;
  /** Says so, for a step that is not even tried without a connection. */
  needsConnection: () => void;
}>;

const Context = createContext<OfflineContext | null>(null);

/** Offline work on this page; null where it is off (and while another account is viewed). */
export const useOffline = () => useContext(Context);

const RETRY_MS = 1_500;
const NOTICE_MS = 7_000;
/** A page opened from its copy asks at once whether the connection is back. An answer this quick is not worth a word. */
const QUICK_MS = 1_200;
const ASKED_WITHIN_MS = 4_000;

export function OfflineProvider({ setup, messages, children }: Readonly<{ setup: OfflineSetup | null | undefined; messages: OfflineMessages; children: ReactNode }>) {
  const state = useSyncExternalStore(subscribeOffline, getOfflineState, getServerOfflineState);
  const userId = setup?.owner.userId ?? null;
  const role = setup?.owner.role ?? null;
  const branchId = setup?.owner.branchId ?? null;
  const on = setup?.mode === "on";
  const pages = setup?.pages.join("\n") ?? "";
  const router = useRouter();
  const pathname = usePathname();
  const [notice, setNotice] = useState<OfflineContext["notice"]>(null);
  const dataAt = setup?.dataAt ?? 0;
  /** When something was last stored on the device: what the person pressed was kept, whatever else the page asked for then. */
  const storedAt = useRef(0);
  const save = useCallback((items: readonly NewOp[], options?: SaveOptions) => saveOps(items, {
    ...options,
    onStored: () => { storedAt.current = Date.now(); setNotice((now) => (now === "live" ? null : now)); options?.onStored?.(); },
  }), []);

  useEffect(() => (userId ? startOffline({ userId, role, branchId }, on) : undefined), [userId, role, branchId, on]);

  // Preparing pages waits until the page in front of the person has finished.
  useEffect(() => {
    if (!userId || !on) { if (!on) void removeWorker().catch(() => {}); return; }
    const timer = window.setTimeout(() => { void startWorker(userId, pages.split("\n")).catch(() => {}); }, 2_500);
    return () => window.clearTimeout(timer);
    // Also when the page's data was read again (`dataAt`: another filter, a refresh) and when the connection is back:
    // the device then opens it as it was last shown.
  }, [userId, on, pages, pathname, dataAt, state.online]);

  // The connection is back: what is shown may be a copy, or have missed changes. Read again once nothing is being filled
  // in. A page opened from its copy asks once by itself, quietly; the person sees the page meanwhile.
  useEffect(() => {
    if (!userId || !on) return;
    let timer: number | undefined;
    let ended = false;
    const refresh = async () => {
      if (await refreshPage(() => router.refresh()) === NOT_NOW && !ended) timer = window.setTimeout(refresh, RETRY_MS);
    };
    const back = () => {
      window.clearTimeout(timer);
      copyReplaced();
      void refresh();
    };
    let said = false;
    const stop = onConnection((online) => { said = true; if (online) back(); });
    void openedFromCopy().then(async (copied) => {
      if (!copied || ended) return;
      if (copied === "lost") connectionFailed();
      const quiet = window.setTimeout(connectionFailed, QUICK_MS);
      const answered = await checkConnection();
      window.clearTimeout(quiet);
      // Said to be lost meanwhile: its return is announced (`onConnection`). Else nobody does.
      if (answered && !ended && !said) back();
    }).catch(() => {});
    return () => { ended = true; stop(); window.clearTimeout(timer); };
  }, [userId, on, router]);

  // Without a connection a link opens the page as the device last kept it.
  useEffect(() => {
    if (!userId || !on) return;
    window.addEventListener("click", openLinkKept, true);
    const heard = (event: Event) => setNotice((event as CustomEvent<OfflineNotice>).detail);
    window.addEventListener(NOTICE_EVENT, heard);
    return () => { window.removeEventListener("click", openLinkKept, true); window.removeEventListener(NOTICE_EVENT, heard); };
  }, [userId, on]);

  // What was sent is now in the server's own data: read it, and keep the page as it is now.
  useEffect(() => {
    if (!userId) return;
    let timer: number | undefined;
    const refresh = async () => {
      if (await refreshPage(() => router.refresh()) === NOT_NOW) timer = window.setTimeout(refresh, RETRY_MS);
    };
    const stop = onApplied(() => {
      window.clearTimeout(timer);
      // Several requests in a row: once, after the last.
      timer = window.setTimeout(function read() {
        // Not half of a task: read, and kept, once all of it has arrived.
        if (sendingJobs()) { timer = window.setTimeout(read, RETRY_MS); return; }
        void refresh();
        if (on) void keepPages([...new Set(["/", window.location.pathname + window.location.search])], true).catch(() => {});
      }, 700);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [userId, on, router]);

  // An action that needs the server got no answer (`public/sw.js`).
  useEffect(() => {
    if (!on || !("serviceWorker" in navigator)) return;
    const heard = (event: MessageEvent<{ type?: string }>) => {
      const type = event.data?.type;
      if (type !== "suc-action-failed" && type !== "suc-unanswered") return;
      // The first sign of a lost connection, or that it may be back: asked once.
      if (isOnline() || type === "suc-action-failed") void checkConnection();
      if (type === "suc-action-failed" && Date.now() - pressedAt < ASKED_WITHIN_MS && Date.now() - storedAt.current > ASKED_WITHIN_MS) setNotice((now) => now ?? "live");
    };
    // What the page asks for by itself (counts, new messages) fails quietly: only an answer to a press is said.
    let pressedAt = 0;
    const pressed = () => { pressedAt = Date.now(); };
    const presses = ["click", "submit"] as const;
    presses.forEach((name) => document.addEventListener(name, pressed, true));
    navigator.serviceWorker.addEventListener("message", heard);
    return () => {
      presses.forEach((name) => document.removeEventListener(name, pressed, true));
      navigator.serviceWorker.removeEventListener("message", heard);
    };
  }, [on]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const value = useMemo<OfflineContext | null>(() => (userId ? { on, userId, dataAt, copy: messages, state, save, notice, needsConnection: () => setNotice("live") } : null), [userId, on, dataAt, messages, state, save, notice]);
  return (
    <Context.Provider value={value}>
      {children}
    </Context.Provider>
  );
}

/** "3 operations and 12 photos". */
export function waitingSummary(copy: OfflineMessages, counts: Readonly<{ waiting: number; files: number }>): string {
  const operations = fill(copy.bar.operations, { count: counts.waiting });
  return counts.files > 0 ? `${operations}${copy.bar.and}${fill(copy.bar.files, { count: counts.files })}` : operations;
}

/**
 * For every sign-out form: asks first when work on this device was not sent, and removes the account's prepared
 * pages. Unsent work itself always stays, for the same account.
 */
export function useSignOutGuard(): Readonly<{ onSubmit: (event: FormEvent<HTMLFormElement>) => void; node: ReactNode }> {
  const offline = useOffline();
  const [confirm, node] = useConfirm();
  const agreed = useRef(false);
  const onSubmit = useCallback((event: FormEvent<HTMLFormElement>) => {
    if (!offline || agreed.current) return;
    const form = event.currentTarget;
    event.preventDefault();
    // Without a connection the session cannot be ended: the page stays.
    if (!offline.state.online) return offline.needsConnection();
    const counts = countOps(offline.state.ops);
    void (async () => {
      const { page } = offline.copy;
      if (counts.waiting > 0 && !(await confirm({ title: page.signOutTitle, message: fill(page.signOutText, { summary: waitingSummary(offline.copy, counts) }), confirmLabel: page.signOutConfirm, cancelLabel: page.cancel, tone: "brand" }))) return;
      await forgetPages(offline.userId).catch(() => {});
      agreed.current = true;
      form.requestSubmit();
      agreed.current = false;
    })();
  }, [offline, confirm]);
  return { onSubmit, node };
}
