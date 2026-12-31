"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill, formatters } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { dropDraft, listDrafts, storageState, type DraftKey } from "@/features/offline/client/db";
import { discardOperation, retryOp, syncNow } from "@/features/offline/client/engine";
import { saveCopy } from "@/features/offline/client/save-copy";
import { prepareAll } from "@/features/offline/client/worker";
import { blockedBy, countOps, isUnsent, needsPerson, opStatus, withDependents, type OfflineOp, type OpKind, type OpStatus } from "@/features/offline/model";
import type { Locale } from "@/i18n/config";
import { REMEMBER_ME_COOKIE } from "@/lib/supabase/cookie-policy";
import type { Messages } from "@/i18n/types";
import { useOffline } from "./offline-provider";
import { operationName } from "./waiting-here";

const TONE: Readonly<Record<OpStatus, string>> = {
  draft: "tone-neutral", saved: "tone-warning", pending: "tone-info", syncing: "tone-info", uploading: "tone-info",
  synced: "tone-success", failed: "tone-danger", conflict: "tone-danger", attention: "tone-danger",
};
const SHOWN = 50;

function size(bytes: number, locale: Locale): string {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, "gigabyte"] : [bytes / 1e6, "megabyte"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, maximumFractionDigits: 1 }).format(value);
}

/** Everything this device holds for the account: what waits, what needs a decision, and what was sent. */
export function SyncWorkspace({ locale, messages, pages }: Readonly<{ locale: Locale; messages: Messages; pages: readonly string[] }>) {
  const offline = useOffline();
  const copy = messages.offline;
  const text = copy.page;
  const format = formatters(locale);
  const [confirm, confirmNode] = useConfirm();
  const [room, setRoom] = useState<{ usage?: number; quota?: number } | null>(null);
  const [preparing, setPreparing] = useState<"idle" | "busy" | "done">("idle");
  // Without "Remember me" the sign-in ends with the browser, and pages open offline only for someone signed in.
  const [endsWithBrowser, setEndsWithBrowser] = useState(false);
  const [drafts, setDrafts] = useState<readonly { key: DraftKey; at: number }[]>([]);
  const stored = offline?.state.ops.length ?? 0;
  const userId = offline?.userId;
  useEffect(() => {
    let current = true;
    void storageState().then((value) => {
      if (!current) return;
      setRoom(value);
      setEndsWithBrowser(document.cookie.split("; ").includes(`${REMEMBER_ME_COOKIE}=0`));
    });
    if (userId) void listDrafts(userId).then((value) => { if (current) setDrafts(value); }).catch(() => {});
    return () => { current = false; };
  }, [stored, userId]);

  const header = <DashboardHeader title={text.title} description={text.description} messages={messages} showControls={false} showHeaderImage={false} />;
  if (!offline) return <>{header}<p className="notice" role="status">{text.off}</p></>;

  const { state } = offline;
  const counts = countOps(state.ops);
  const person = state.ops.filter(needsPerson);
  const waiting = state.ops.filter((op) => isUnsent(op) && !needsPerson(op));
  const synced = state.ops.filter((op) => !isUnsent(op)).reverse().slice(0, SHOWN);
  const nameOf = (op: OfflineOp) => operationName(copy, op);
  const time = (ms: number) => format.dateTime(new Date(ms).toISOString());

  function reasonOf(op: OfflineOp): string | null {
    const reasons: Readonly<Record<string, string>> = copy.reasons;
    if (op.state === "synced") return null;
    if (op.error && op.error in reasons) return reasons[op.error];
    return needsPerson(op) ? reasons[op.state] : op.state === "failed" ? reasons.failed : null;
  }

  async function discard(op: OfflineOp) {
    const more = withDependents(state.ops, op.id).length - 1;
    const message = `${text.discardText}${more > 0 ? ` ${fill(text.discardMore, { count: more })}` : ""}`;
    if (await confirm({ title: text.discardTitle, message, confirmLabel: text.discardConfirm, cancelLabel: text.cancel })) await discardOperation(op.id);
  }

  async function discardDraft(key: DraftKey) {
    if (!offline || !(await confirm({ title: text.discardTitle, message: text.draftDiscardText, confirmLabel: text.discardConfirm, cancelLabel: text.cancel }))) return;
    await dropDraft(offline.userId, key).catch(() => {});
    setDrafts((current) => current.filter((draft) => draft.key !== key));
  }

  async function prepare() {
    if (!offline?.on) return;
    setPreparing("busy");
    await prepareAll(offline.userId, pages).catch(() => {});
    setPreparing("done");
  }

  const row = (op: OfflineOp): ReactNode => {
    const status = opStatus(op, state.online);
    const reason = reasonOf(op);
    const first = isUnsent(op) && !needsPerson(op) ? blockedBy(state.ops, op).find(needsPerson) : undefined;
    return (
      <div className="row-item" key={op.id} data-op={op.kind} data-state={op.state}>
        <div className="row-text">
          <strong>{nameOf(op)}{op.label ? ` · ${op.label}` : ""}</strong>
          <small>{fill(text.recorded, { time: time(op.capturedAt) })}{op.syncedAt ? ` · ${fill(text.sent, { time: time(op.syncedAt) })}` : ""}{op.files.length > 0 ? ` · ${fill(text.filesState, { done: op.state === "synced" ? op.files.length : 0, total: op.files.length })}` : ""}</small>
          {first ? <small>{fill(text.after, { name: nameOf(first) })}</small> : null}
          {reason ? <small className={`notice ${needsPerson(op) || op.state === "failed" ? "tone-danger" : ""}`}>{reason}</small> : null}
          {needsPerson(op) || op.state === "failed" ? (
            <div className="form-actions">
              <button type="button" className="btn compact primary" onClick={() => void retryOp(op.id)}>{op.error === "tooOld" ? text.keepOld : text.retry}</button>
              <button type="button" className="btn compact" onClick={() => void saveCopy(op, nameOf(op), locale)}>{text.copy}</button>
              <button type="button" className="btn compact danger" onClick={() => void discard(op)}>{text.discard}</button>
            </div>
          ) : null}
        </div>
        <span className={`status sm ${TONE[status]}`}>{copy.states[status]}</span>
      </div>
    );
  };

  const metrics = ([["waiting", counts.waiting - counts.person], ["files", counts.files], ["syncing", counts.syncing], ["person", counts.person], ["failed", counts.failed], ["synced", counts.synced]] as const);
  return (
    <>
      <DashboardHeader title={text.title} description={text.description} messages={messages} showControls={false} showHeaderImage={false}
        action={<button type="button" className="btn primary" onClick={() => void syncNow()} disabled={!state.online || state.running} aria-busy={state.running || undefined}>{state.running ? text.syncing : text.syncNow}</button>} />
      <p className={`notice sync-state ${state.online ? "tone-success" : "tone-warning"}`} role="status">
        {state.online ? text.connected : text.disconnected} · {state.lastSyncAt ? fill(text.lastSync, { time: time(state.lastSyncAt) }) : synced[0]?.syncedAt ? fill(text.lastSync, { time: time(synced[0].syncedAt) }) : text.neverSynced}
      </p>
      <section className="metrics" aria-label={text.title}>
        {metrics.map(([key, value]) => (
          <article className="metric" key={key} data-count={key}>
            <div className="metric-head"><span>{text.counts[key]}</span></div>
            <div className="metric-bottom"><span className="metric-note">{text.countNotes[key]}</span><strong className="metric-value">{format.number(value)}</strong></div>
          </article>
        ))}
      </section>
      {person.length > 0 ? <Card title={text.personTitle} description={text.personDescription}><div className="row-list">{person.map(row)}</div></Card> : null}
      <section className="content-grid sync-lists" aria-label={text.waitingTitle}>
        <Card title={text.waitingTitle} description={text.waitingDescription}>
          {waiting.length > 0 ? <div className="row-list">{waiting.map(row)}</div> : <div className="empty-state centered"><strong>{text.emptyWaiting}</strong>{person.length === 0 ? <p>{text.emptyAll}</p> : null}</div>}
        </Card>
        <Card title={text.syncedTitle} description={text.syncedDescription}>
          {synced.length > 0 ? <div className="row-list">{synced.map(row)}</div> : <p className="empty-state">{text.emptySynced}</p>}
        </Card>
      </section>
      {drafts.length > 0 ? (
        <Card title={text.draftsTitle} description={text.draftsDescription}>
          <div className="row-list">
            {drafts.map(({ key, at }) => (
              <div className="row-item" key={key} data-draft={key}>
                <div className="row-text">
                  <strong>{copy.kinds[key.split(":")[0] as OpKind]}</strong>
                  <small>{fill(text.draftSaved, { time: time(at) })}</small>
                  <div className="form-actions"><button type="button" className="btn compact danger" onClick={() => void discardDraft(key)}>{text.discard}</button></div>
                </div>
                <span className={`status sm ${TONE.draft}`}>{copy.states.draft}</span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      <Card kind="content" title={text.storageTitle} description={room?.quota ? fill(text.storageUsed, { used: size(room.usage ?? 0, locale), total: size(room.quota, locale) }) : text.storageUnknown}
        actions={offline.on ? <button type="button" className="btn compact" onClick={() => void prepare()} disabled={!state.online || preparing === "busy"} aria-busy={preparing === "busy" || undefined}>{preparing === "busy" ? text.preparing : preparing === "done" ? text.prepared : text.prepare}</button> : undefined}>
        <p className="notice sync-device-note">{text.deviceNote}</p>
        {endsWithBrowser ? <p className="notice tone-warning" role="note">{text.rememberNote}</p> : null}
      </Card>
      {confirmNode}
    </>
  );
}
