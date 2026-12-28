"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill } from "@/components/fleet/format";
import { refreshPage } from "@/components/layout/page-refresh";
import { NOT_NOW } from "@/features/live/task";
import { getOfflineState, getServerOfflineState, onApplied, saveOps, startOffline, subscribeOffline, type OfflineState, type SaveOptions, type SaveResult } from "@/features/offline/client/engine";
import type { NewOp, Owner } from "@/features/offline/client/db";
import { connectionFailed, onConnection } from "@/features/offline/client/connection";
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
  /** A step the person just asked for needs the server, and got no answer. */
  liveFailed: boolean;
  /** Says so, for a step that is not even tried without a connection. */
  needsConnection: () => void;
}>;

const Context = createContext<OfflineContext | null>(null);

/** Offline work on this page; null where it is off (and while another account is viewed). */
export const useOffline = () => useContext(Context);

const RETRY_MS = 1_500;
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
  const [failedAction, setFailedAction] = useState(false);
  /** When something was last stored on the device: what the person pressed was kept, whatever else the page asked for then. */
  const storedAt = useRef(0);
  const save = useCallback((items: readonly NewOp[], options?: SaveOptions) => saveOps(items, {
    ...options,
    onStored: () => { storedAt.current = Date.now(); setFailedAction(false); options?.onStored?.(); },
  }), []);

  useEffect(() => (userId ? startOffline({ userId, role, branchId }) : undefined), [userId, role, branchId]);

  // Preparing pages waits until the page in front of the person has finished.
  useEffect(() => {
    if (!userId || !on) { if (!on) void removeWorker().catch(() => {}); return; }
    const timer = window.setTimeout(() => { void startWorker(userId, pages.split("\n")).catch(() => {}); }, 2_500);
    return () => window.clearTimeout(timer);
  }, [userId, on, pages, pathname]);

  // Opened from its copy because the server could not make it: said as "no connection", and read again when that is over.
  useEffect(() => {
    if (!userId || !on) return;
    let stop: (() => void) | undefined;
    let ended = false;
    void openedFromCopy().then((copied) => {
      if (!copied || ended) return;
      stop = onConnection((online) => {
        if (!online) return;
        stop?.();
        copyReplaced();
        void refreshPage(() => router.refresh());
      });
      connectionFailed();
    }).catch(() => {});
    return () => { ended = true; stop?.(); };
  }, [userId, on, router]);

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
      timer = window.setTimeout(() => {
        void refresh();
        if (on) void keepPages([...new Set(["/", window.location.pathname + window.location.search])], true).catch(() => {});
      }, 700);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [userId, on, router]);

  // An action that needs the server got no answer (`public/sw.js`).
  useEffect(() => {
    if (!on || !("serviceWorker" in navigator)) return;
    const heard = (event: MessageEvent<{ type?: string }>) => { if (event.data?.type === "suc-action-failed" && Date.now() - pressedAt < ASKED_WITHIN_MS && Date.now() - storedAt.current > ASKED_WITHIN_MS) setFailedAction(true); };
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
    if (!failedAction) return;
    const timer = window.setTimeout(() => setFailedAction(false), 7_000);
    return () => window.clearTimeout(timer);
  }, [failedAction]);

  const dataAt = setup?.dataAt ?? 0;
  const value = useMemo<OfflineContext | null>(() => (userId ? { on, userId, dataAt, copy: messages, state, save, liveFailed: failedAction, needsConnection: () => setFailedAction(true) } : null), [userId, on, dataAt, messages, state, save, failedAction]);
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
