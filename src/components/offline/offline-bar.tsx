"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { fill } from "@/components/fleet/format";
import { syncNow } from "@/features/offline/client/engine";
import { countOps } from "@/features/offline/model";
import { getLocalizedPath } from "@/i18n/config";
import { useOffline, waitingSummary } from "./offline-provider";

const SENT_SHOWN_MS = 6_000;

/**
 * One line above the page, only when there is something to say: no connection, work waiting or on its way, a decision
 * needed, or everything sent. It never covers the page.
 */
export function OfflineBar() {
  const offline = useOffline();
  const [sent, setSent] = useState(false);
  const waitingBefore = useRef(0);
  const counts = countOps(offline?.state.ops ?? []);
  useEffect(() => {
    const before = waitingBefore.current;
    waitingBefore.current = counts.waiting;
    if (before === 0 || counts.waiting > 0) return;
    setSent(true);
    const timer = window.setTimeout(() => setSent(false), SENT_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [counts.waiting]);
  if (!offline || !offline.state.ready) return null;

  const { state, copy } = offline;
  const text = copy.bar;
  const summary = waitingSummary(copy, counts);
  const sending = counts.waiting - counts.person;
  const line = ((): { tone: string; text: string; sync?: boolean; signIn?: boolean } | null => {
    if (state.broken) return offline.on ? { tone: "tone-warning", text: text.broken } : null;
    if (state.pause === "signIn" && counts.waiting > 0) return { tone: "tone-warning", text: text.signIn, signIn: true };
    if (state.pause === "noAccess" && counts.waiting > 0) return { tone: "tone-danger", text: text.noAccess, sync: true };
    if (state.pause === "off" && counts.waiting > 0) return { tone: "tone-warning", text: text.off };
    if (state.storage === "full") return { tone: "tone-danger", text: text.storageFull };
    if (!state.online) return { tone: "tone-warning", text: counts.waiting > 0 ? fill(text.offlineWaiting, { summary }) : text.offline };
    if (counts.person > 0) return { tone: "tone-danger", text: fill(text.person, { count: counts.person }) };
    if (counts.failed > 0) return { tone: "tone-danger", text: fill(text.failed, { count: counts.failed }), sync: true };
    if (sending > 0 && (state.running || counts.syncing > 0)) return { tone: "tone-info", text: fill(text.syncing, { summary }) };
    if (sending > 0) return { tone: "tone-info", text: fill(text.waiting, { summary }), sync: true };
    if (state.storage === "low") return { tone: "tone-warning", text: text.storageLow };
    return sent ? { tone: "tone-success", text: text.synced } : null;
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
      {offline.liveFailed ? <LiveToast title={copy.live.title} text={copy.live.text} /> : null}
    </div>
  );
}

/** Above an open dialog too: that is where the step was asked for. */
function LiveToast({ title, text }: Readonly<{ title: string; text: string }>) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.showPopover?.(); }, []);
  return <div ref={box} popover="manual" className="toast show offline-live-toast" role="alert"><strong>{title}</strong> {text}</div>;
}
