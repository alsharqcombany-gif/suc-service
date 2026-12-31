"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { createContext, useContext, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fill } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, SendIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useViewOnly } from "@/components/layout/view-only";
import { appealWorkReport, withdrawWorkAppeal } from "@/features/appeals/actions";
import { APPEAL_REASON_MAX, APPEAL_REASON_MIN, appealRefusal, latestAppeal, type ReportAppeal, type WorkerAppeals } from "@/features/appeals/model";
import type { WorkReport } from "@/features/work/model";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useRecord, useRefresh } from "@/components/offline/use-local";
import { isUnsent } from "@/features/offline/model";

type AppealsContext = Readonly<{ state: WorkerAppeals; workerId: string }>;

const Context = createContext<AppealsContext | null>(null);

/** The Worker's appeals for the task rows inside (2026-12-22); without it the rows show none (Car Wash, Follow-up). */
export function AppealsProvider({ value, children }: Readonly<{ value: AppealsContext | null; children: ReactNode }>) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

function stateLabel(appeal: ReportAppeal, messages: Messages): string {
  const states = messages.appeals.states;
  return appeal.status === "reopened" && appeal.rereviewedAt ? states.rereviewed : states[appeal.status];
}

/** A task's appeal: its state and the Admin's reason, or the Appeal button when the task may be appealed now. */
export function AppealLine({ report, messages }: Readonly<{ report: WorkReport; messages: Messages }>) {
  const tx = useContentText();
  const context = useContext(Context);
  const copy = messages.appeals;
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useRecord();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  if (!context) return null;
  const latest = latestAppeal(context.state, report.id);
  // One written on this device is on its way: a second one would be refused.
  const waiting = offline?.state.ops.some((op) => op.kind === "appeal.submit" && op.entityId === report.id && isUnsent(op)) ?? false;
  const refusal = waiting ? "alreadyAppealed" : appealRefusal(report, context.state);
  // Nothing to say about a task that was never appealed and cannot be.
  if (!latest && !waiting && refusal !== "ok") return null;

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
    startTransition(async () => {
      if (record && offline) {
        const sent = await record([{ kind: "appeal.submit", entityId: report.id, payload: { reason }, label: reason.slice(0, 60) }], { draft: `appeal.submit:${report.id}` });
        if (!sent.ok) return setError(sent.message ?? copy.errors[(sent.error in copy.errors ? sent.error : "failed") as keyof typeof copy.errors]);
        setError(null);
        setOpen(false);
        toast.show(sent.saved ? offline.copy.saved.toast : copy.submitted);
        return refresh(true);
      }
      const result = await appealWorkReport(report.id, reason).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      setOpen(false);
      toast.show(copy.submitted);
      refresh();
    });
  }

  async function withdraw(appeal: ReportAppeal) {
    if (!(await confirm({ title: copy.withdraw, message: copy.withdrawConfirm, confirmLabel: copy.withdraw, cancelLabel: copy.cancel, icon: <WarningIcon /> }))) return;
    startTransition(async () => {
      const result = await nowOrLater({ action: "appeals.withdraw", args: [appeal.id], entityId: appeal.id, label: appeal.reason }, () => withdrawWorkAppeal(appeal.id)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      if (isLater(result)) return;
      toast.show(copy.withdrawn);
      refresh();
    });
  }

  const mineOpen = latest?.status === "open" && latest.workerId === context.workerId;
  return (
    <>
      {latest ? (
        <small className="work-appeal">
          <span className={`status sm no-dot ${latest.status === "open" ? "tone-warning" : latest.status === "modified" ? "tone-success" : "tone-neutral"}`}>{stateLabel(latest, messages)}</span>
          {latest.status === "open" ? <span dir="auto">{fill(copy.reasonLine, { reason: tx(latest.reason) })}</span> : null}
          {latest.decisionNote ? <span dir="auto">{fill(copy.decisionLine, { note: tx(latest.decisionNote) })}</span> : null}
        </small>
      ) : null}
      {waiting ? <OnDevice record={{ onDevice: true }} /> : null}
      {viewOnly ? null : (
        <div className="form-actions">
          {refusal === "ok" ? <button type="button" className="btn compact" onClick={() => { setError(null); setOpen(true); }} disabled={pending}>{copy.appeal}</button> : null}
          {mineOpen && latest ? <button type="button" className="btn compact secondary" onClick={() => void withdraw(latest)} disabled={pending}>{copy.withdraw}</button> : null}
        </div>
      )}
      {error && !open ? <small className="notice tone-danger" role="alert">{error}</small> : null}
      {open ? (
        <FleetModal open onClose={() => { if (!pending) setOpen(false); }} titleId={`appeal-title-${report.id}`} title={copy.dialogTitle} description={copy.dialogDescription} busy={pending} icon={<WarningIcon />}>
          <form className="fleet-form" onSubmit={send} aria-busy={pending || undefined}>
            <fieldset className="fleet-fieldset" disabled={pending}>
              <FormDraft name={`appeal.submit:${report.id}`} />
              {report.participants.length > 0 ? <p className="field-hint">{copy.sharedHint}</p> : null}
              <label className="field">
                <span className="field-label">{copy.reason} <span className="required">*</span></span>
                <textarea className="textarea" name="reason" rows={4} required minLength={APPEAL_REASON_MIN} maxLength={APPEAL_REASON_MAX} placeholder={copy.reasonPlaceholder} dir="auto" aria-invalid={error ? true : undefined} />
              </label>
              {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" aria-busy={pending || undefined}><SendIcon />{pending ? copy.submitting : copy.submit}</button>
                <button className="btn secondary" type="button" onClick={() => setOpen(false)}><CancelIcon />{copy.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        </FleetModal>
      ) : null}
      {mineOpen ? confirmNode : null}
      {toast.node}
    </>
  );
}
