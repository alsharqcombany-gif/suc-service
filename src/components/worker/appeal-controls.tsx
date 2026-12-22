"use client";

import { createContext, useContext, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, SendIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useViewOnly } from "@/components/layout/view-only";
import { appealWorkReport, withdrawWorkAppeal } from "@/features/appeals/actions";
import { APPEAL_REASON_MAX, APPEAL_REASON_MIN, appealRefusal, latestAppeal, type AppealRules, type ReportAppeal, type WorkerAppeals } from "@/features/appeals/model";
import type { WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type AppealsContext = Readonly<{ state: WorkerAppeals; workerId: string; /** When the page was made (ms): the 7 days and the week are counted from it. */ now: number }>;

const Context = createContext<AppealsContext | null>(null);

/** The Worker's appeals for the task rows inside (2026-12-22); without it the rows show none (Car Wash, Follow-up). */
export function AppealsProvider({ value, children }: Readonly<{ value: AppealsContext | null; children: ReactNode }>) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** "You may appeal a rejected task or an approval with fewer than 5 points within 7 days…" */
export function appealRulesLine(rules: AppealRules, messages: Messages, locale: Locale): string {
  const copy = messages.appeals;
  const number = new Intl.NumberFormat(locale);
  const cases = [
    copy.rulesRejected,
    rules.pointsBelow !== null ? fill(copy.rulesPoints, { value: number.format(rules.pointsBelow) }) : null,
    rules.starsBelow !== null ? fill(copy.rulesStars, { value: number.format(rules.starsBelow) }) : null,
  ].filter((item): item is string => item !== null);
  return fill(copy.rulesLine, { list: new Intl.ListFormat(locale, { type: "disjunction" }).format(cases), days: number.format(rules.days) });
}

function stateLabel(appeal: ReportAppeal, messages: Messages): string {
  const states = messages.appeals.states;
  return appeal.status === "reopened" && appeal.rereviewedAt ? states.rereviewed : states[appeal.status];
}

/** A task's appeal: its state and the Admin's reason, or the Appeal button when the task may be appealed now. */
export function AppealLine({ report, messages, locale }: Readonly<{ report: WorkReport; messages: Messages; locale: Locale }>) {
  const context = useContext(Context);
  const copy = messages.appeals;
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  if (!context) return null;
  const latest = latestAppeal(context.state, report.id);
  const refusal = appealRefusal(report, context.state, context.workerId, context.now);
  // Nothing to say about a task that was never appealed and cannot be.
  if (!latest && refusal !== "ok" && refusal !== "weekly") return null;
  // The weekly limit is worth saying only on a task that could otherwise be appealed.
  const weekly = refusal === "weekly" && !latest;

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const reason = new FormData(event.currentTarget).get("reason");
    startTransition(async () => {
      const result = await appealWorkReport(report.id, reason).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      setOpen(false);
      toast.show(copy.submitted);
      router.refresh();
    });
  }

  async function withdraw(appeal: ReportAppeal) {
    if (!(await confirm({ title: copy.withdraw, message: copy.withdrawConfirm, confirmLabel: copy.withdraw, cancelLabel: copy.cancel, icon: <WarningIcon /> }))) return;
    startTransition(async () => {
      const result = await withdrawWorkAppeal(appeal.id).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      toast.show(copy.withdrawn);
      router.refresh();
    });
  }

  const mineOpen = latest?.status === "open" && latest.workerId === context.workerId;
  return (
    <>
      {latest ? (
        <small className="work-appeal">
          <span className={`status sm no-dot ${latest.status === "open" ? "tone-warning" : latest.status === "modified" ? "tone-success" : "tone-neutral"}`}>{stateLabel(latest, messages)}</span>
          {latest.status === "open" ? <span dir="auto">{fill(copy.reasonLine, { reason: latest.reason })}</span> : null}
          {latest.decisionNote ? <span dir="auto">{fill(copy.decisionLine, { note: latest.decisionNote })}</span> : null}
        </small>
      ) : null}
      {weekly ? <small className="field-hint">{copy.weeklyHint}</small> : null}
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
              <p className="field-hint">{appealRulesLine(context.state.rules, messages, locale)}</p>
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
