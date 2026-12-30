"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon } from "@/components/fleet/modal-icons";
import { PageLoading } from "@/components/layout/page-status";
import type { Messages } from "@/i18n/types";

/** Kept outside the pages: the popup opens while the finished task's page is leaving and stays over the dashboard that replaces it. */
let shown = false;
const listeners = new Set<() => void>();
export function showTaskDone(show: boolean) {
  if (shown === show) return;
  shown = show;
  listeners.forEach((listener) => listener());
}
const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTaskDone = () => useSyncExternalStore(listen, () => shown, () => false);

/** "Finished" over the dashboard (user request 2026-12-29), with `action`, the button that starts the next work. */
export function TaskDonePopup({ messages, action }: Readonly<{ messages: Messages; action: ReactNode }>) {
  const copy = messages.operations.lock;
  const open = useTaskDone();
  const close = () => showTaskDone(false);
  return (
    <FleetModal open={open} onClose={close} titleId="task-done-title" title={copy.doneTitle} description={copy.doneHeading} icon={<CheckIcon />} tone="success" className="task-done-modal" message>
      <p className="active-task-done-text">{copy.doneText}</p>
      <ModalActions>
        {action}
        <button type="button" className="btn secondary" onClick={close}><CancelIcon />{messages.fleet.common.close}</button>
      </ModalActions>
    </FleetModal>
  );
}

/** How long the dashboard's outline waits for the dashboard itself before `children` say how things stand. */
const OUTLINE_MS = 8_000;

/** Between the finished task and the dashboard the server sends next: its outline, not a page of its own. */
export function LeavingTask({ online, children }: Readonly<{ online: boolean; children: ReactNode }>) {
  const popup = useTaskDone();
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), OUTLINE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return popup || (online && !late) ? <div className="task-leaving"><PageLoading /></div> : children;
}
