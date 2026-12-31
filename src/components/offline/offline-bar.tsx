"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { fill } from "@/components/fleet/format";
import { syncNow } from "@/features/offline/client/engine";
import type { OfflineNotice } from "@/features/offline/client/navigate";
import { countOps, type UploadJob } from "@/features/offline/model";
import type { OfflineMessages } from "@/i18n/types";
import { getLocalizedPath } from "@/i18n/config";
import { useOffline, waitingSummary } from "./offline-provider";

/**
 * One line above the page, only when the person has to know something: no connection, a decision needed, or work that could not
 * be sent. Sending itself says nothing (user request 2026-12-29), except for tasks, trips and cards done without a connection: which one
 * is being uploaded, and that it arrived (user request 2026-12-31). The details are on the sync page. It never covers the page.
 */
export function OfflineBar() {
  const offline = useOffline();
  const counts = countOps(offline?.state.ops ?? []);
  if (!offline || !offline.state.ready) return null;

  const { state, copy } = offline;
  const text = copy.bar;
  const summary = waitingSummary(copy, counts);
  const line = ((): { tone: string; text: string; sync?: boolean; signIn?: boolean } | null => {
    if (state.broken) return offline.on ? { tone: "tone-warning", text: text.broken } : null;
    if (state.pause === "signIn" && counts.waiting > 0) return { tone: "tone-warning", text: text.signIn, signIn: true };
    if (state.pause === "noAccess" && counts.waiting > 0) return { tone: "tone-danger", text: text.noAccess, sync: true };
    if (state.pause === "off" && counts.waiting > 0) return { tone: "tone-warning", text: text.off };
    if (state.storage === "full") return { tone: "tone-danger", text: text.storageFull };
    if (!state.online) return { tone: "tone-warning", text: counts.waiting > 0 ? fill(text.offlineWaiting, { summary }) : text.offline };
    if (state.running && state.uploading) return { tone: "tone-info", text: uploadText(copy, state.uploading, "now") };
    if (counts.person > 0) return { tone: "tone-danger", text: fill(text.person, { count: counts.person }) };
    if (counts.failed > 0) return { tone: "tone-danger", text: fill(text.failed, { count: counts.failed }), sync: true };
    return state.storage === "low" ? { tone: "tone-warning", text: text.storageLow } : null;
  })();

  return (
    <div className="offline-bar-slot" role="status" aria-live="polite">
      {line ? (
        <div className={`offline-bar ${line.tone}`}>
          <i aria-hidden="true" />
          <span>{line.text}</span>
          {line.sync ? <button type="button" className="link-button" onClick={() => void syncNow()}>{text.retry}</button> : null}
          {line.signIn ? <Link href={getLocalizedPath("ar", "login")} prefetch={false}>{text.signInAction}</Link> : null}
          <Link href={getLocalizedPath("ar", "account-sync")}>{text.details}</Link>
        </div>
      ) : null}
      {offline.notice ? <NoticeToast key={offline.notice} {...toastOf(copy, offline.notice)} />
        : state.uploaded ? <NoticeToast key={state.uploaded.key} text={uploadText(copy, state.uploaded, "done")} good top /> : null}
    </div>
  );
}

/** "Uploading task 1 of 2 · Regular wash · 5455 SDF · Photos 4 of 10". */
function uploadText({ upload }: OfflineMessages, job: UploadJob, when: "now" | "done"): string {
  const photos = when === "now" && job.photos > 0 ? fill(upload.photos, { done: job.photosSent, total: job.photos }) : null;
  return [fill(upload[when], { name: upload[job.kind], number: job.number, total: job.total }), job.label, photos].filter(Boolean).join(" · ");
}

type Toast = Readonly<{ title?: string; text: string; good?: boolean; /** Comes by itself: never over the buttons at the bottom of a window on a phone. */ top?: boolean }>;
function toastOf(copy: OfflineMessages, notice: OfflineNotice | "live"): Toast {
  switch (notice) {
    case "live": return { title: copy.live.title, text: copy.live.text };
    case "saved": return { text: copy.saved.toast, good: true };
    case "full": return { text: copy.saved.full };
    case "pageMissing": return { title: copy.live.pageTitle, text: copy.live.pageMissing };
    case "pagePrivate": return { title: copy.live.pageTitle, text: copy.live.pagePrivate };
  }
}

/** Above an open dialog too: that is where the step was asked for. */
function NoticeToast({ title, text, good = false, top = false }: Toast) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.showPopover?.(); }, []);
  return <div ref={box} popover="manual" className={`toast show offline-live-toast${top ? " is-top" : ""}`} role={good ? "status" : "alert"}>{title ? <><strong>{title}</strong> </> : null}{text}</div>;
}
