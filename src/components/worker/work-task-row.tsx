"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SendIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { cancelWorkTask } from "@/features/work/actions";
import { finishedOnTime, participantNames, taskTypeName, type WorkReport, type WorkStatus } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FinishTaskDialog } from "./finish-task-dialog";
import { useViewOnly } from "@/components/layout/view-only";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { holdWorkTask, resumeWorkTask } from "@/features/work/hold-actions";
import { HOLD_REASON_MAX, HOLD_REASON_MIN, type HoldError } from "@/features/work/holds";

const STATUS_TONE: Readonly<Record<WorkStatus, string>> = {
  in_progress: "tone-info",
  pending: "tone-warning",
  approved: "tone-success",
  rejected: "tone-danger",
  recorded: "tone-success",
  cancelled: "tone-neutral",
};

/** While a task is on hold or a hold request waits, the page is refreshed this often: it resumes, or the decision shows. */
const HOLD_REFRESH_MS = 30_000;

/** Refreshes the page while one of the tasks shown is on hold or waits for a decision on a hold. */
export function useHoldRefresh(reports: readonly WorkReport[]) {
  useSafeRefresh(HOLD_REFRESH_MS, { enabled: reports.some((report) => report.status === "in_progress" && (report.holds.paused || report.holds.requested)), onVisible: true });
}

/**
 * Finish, "higher-priority task" (pauses this one) and cancel for the Worker's own task in progress,
 * shared by the dashboard, "My work" and the active task card. Returns the row actions and the dialog
 * and toast to render. `onPaused`: the task is paused now, so the other one can be added.
 */
export function useTaskActions(messages: Messages, onPaused?: () => void) {
  const copy = messages.monitor.work;
  const holds = messages.operations.hold;
  const router = useRouter();
  const toast = useToast();
  const [finishing, setFinishing] = useState<WorkReport | null>(null);
  const [holding, setHolding] = useState<WorkReport | null>(null);
  const [openEnded, setOpenEnded] = useState(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  // Viewing another account: no finish or cancel (the server refuses writes there anyway).
  const viewOnly = useViewOnly();

  async function cancel(report: WorkReport) {
    if (!(await confirm({ title: copy.cancelAction, message: copy.cancelConfirm, confirmLabel: copy.cancelAction, cancelLabel: messages.fleet.common.close, icon: <CancelIcon /> }))) return;
    startTransition(async () => {
      const result = await cancelWorkTask(report.id).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError({ id: report.id, message: copy.errors[result.error] });
      setError(null);
      toast.show(copy.cancelled);
      router.refresh();
    });
  }

  function changeHold(report: WorkReport, change: () => Promise<{ ok: true; outcome?: "granted" | "requested" } | { ok: false; error: HoldError }>) {
    startTransition(async () => {
      const result = await change().catch(() => ({ ok: false as const, error: "failed" as const }));
      setError(result.ok ? null : { id: report.id, message: holds.errors[result.error] });
      if (result.ok) setHolding(null);
      if (result.ok && result.outcome === "granted") onPaused?.();
      if (result.ok) toast.show(result.outcome === "requested" ? holds.requested : result.outcome === "granted" ? holds.added : holds.resumed);
      router.refresh();
    });
  }

  /** The reason comes first; the hold starts (or is requested) when it is sent. */
  function sendHold(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!holding || pending) return;
    const reason = new FormData(event.currentTarget).get("reason");
    changeHold(holding, () => holdWorkTask(holding.id, reason, openEnded));
  }

  function askPause(report: WorkReport) {
    setError(null);
    setOpenEnded(false);
    setHolding(report);
  }

  /** Paused: resume (unless the other task is open). Otherwise pause it for a higher-priority task, or ask for more time. */
  function holdAction(report: WorkReport): ReactNode {
    // A higher-priority task is not paused itself; more time is asked from the task it goes before.
    if (report.interrupts || report.holds.requested) return null;
    if (report.holds.paused && !report.holds.priorityOpen) return <button type="button" className="btn compact" onClick={() => changeHold(report, () => resumeWorkTask(report.id))} disabled={pending}>{holds.resume}</button>;
    return <button type="button" className="btn compact" onClick={() => askPause(report)} disabled={pending}>{report.holds.priorityOpen ? holds.request : holds.add}</button>;
  }

  function actions(report: WorkReport): ReactNode {
    if (report.status !== "in_progress" || viewOnly) return null;
    return (
      <>
        <div className="form-actions">
          {/* A paused task is locked until it resumes. */}
          {report.holds.paused ? null : <button type="button" className="btn primary compact" onClick={() => setFinishing(report)} disabled={pending}>{copy.finishAction}</button>}
          {holdAction(report)}
          {report.holds.paused ? null : <button type="button" className="btn compact" onClick={() => void cancel(report)} disabled={pending}>{copy.cancelAction}</button>}
        </div>
        {error?.id === report.id ? <small className="notice tone-danger" role="alert">{error.message}</small> : null}
      </>
    );
  }

  const node = (
    <>
      <FinishTaskDialog
        messages={messages}
        report={finishing}
        onClose={() => setFinishing(null)}
        onFinished={(status) => {
          setFinishing(null);
          toast.show(status === "recorded" ? copy.recorded : copy.finished);
          router.refresh();
        }}
      />
      <FleetModal open={holding !== null} onClose={() => { if (!pending) setHolding(null); }} titleId="hold-task-title" title={holding?.holds.priorityOpen ? holds.request : holds.add}
        description={holds.startsNow} busy={pending} icon={<ClockIcon />}>
        {holding ? (
          <form className="fleet-form" onSubmit={sendHold} aria-busy={pending || undefined}>
            <fieldset className="fleet-fieldset" disabled={pending}>
              <div className="field" role="radiogroup" aria-labelledby="hold-duration-label">
                <span className="field-label" id="hold-duration-label">{holds.duration} <span className="required">*</span></span>
                {[{ open: false, label: holds.quarter, hint: holding.holds.needsApproval ? holds.quarterApproval : holds.quarterFree }, { open: true, label: holds.openEnded, hint: holds.openEndedHint }].map((choice) => (
                  <label key={choice.label} className="branch-evaluation-toggle">
                    <input type="radio" name="duration" checked={openEnded === choice.open} onChange={() => setOpenEnded(choice.open)} />
                    <span><strong>{choice.label}</strong><small>{choice.hint}</small></span>
                  </label>
                ))}
              </div>
              <label className="field">
                <span className="field-label">{holds.reason} <span className="required">*</span></span>
                <textarea className="textarea" name="reason" rows={3} required minLength={HOLD_REASON_MIN} maxLength={HOLD_REASON_MAX} placeholder={holds.reasonPlaceholder} dir="auto" aria-invalid={error?.id === holding.id || undefined} />
              </label>
              {error?.id === holding.id ? <p className="notice tone-danger" role="alert">{error.message}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" aria-busy={pending || undefined}><SendIcon />{pending ? holds.submitting : holds.submit}</button>
                <button className="btn secondary" type="button" onClick={() => setHolding(null)}><CancelIcon />{holds.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        ) : null}
      </FleetModal>
      {confirmNode}
      {toast.node}
    </>
  );

  return { actions, node, pending, finish: setFinishing, cancel, askPause, resume: (report: WorkReport) => changeHold(report, () => resumeWorkTask(report.id)), error };
}

/** "Paused until 2:30", or until the higher-priority task is done. */
export function pausedLabel(report: WorkReport, messages: Messages, format: ReturnType<typeof formatters>): string {
  const holds = messages.operations.hold;
  return report.holds.until ? fill(holds.onHold, { time: format.time(report.holds.until) }) : holds.onHoldOpen;
}

/** One task: what it was, its details and timing, the reviewer's note, its status, and any actions. */
export function WorkTaskRow({ report, locale, messages, actions, focused = false }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages; actions?: ReactNode; /** Named by the link that opened the page (`?work=`). */ focused?: boolean }>) {
  const copy = messages.monitor.work;
  const format = formatters(locale);
  const type = report.taskType ? taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes) : null;
  const timing = report.status === "in_progress" || report.status === "cancelled"
    ? fill(copy.inProgressSince, { time: format.time(report.startedAt) })
    : [report.durationMinutes ? fill(messages.monitor.durationValue, { minutes: format.number(report.durationMinutes) }) : null,
      finishedOnTime(report) === null ? null : finishedOnTime(report) ? messages.monitor.onTime : messages.monitor.late,
      fill(messages.monitor.workerDashboard.completedAt, { time: format.time(report.completedAt) })].filter(Boolean).join(" · ");
  const photoTotal = report.beforePhotoUrls.length + report.afterPhotoUrls.length;
  const photos = photoTotal > 0 ? fill(copy.photosCount, { count: format.number(photoTotal) }) : null;
  const people = participantNames(report, messages.monitor.work.carWashChip);
  const participants = people.length > 0 ? `${copy.fields.participants}: ${new Intl.ListFormat(locale).format(people)}` : null;

  const holds = messages.operations.hold;
  const active = report.status === "in_progress";
  const holdFacts = [
    report.holds.count > 0 ? fill(holds.summary, { count: format.number(report.holds.count), minutes: format.number(report.holds.minutes) }) : null,
    active && report.holds.requested ? holds.pending : active && report.holds.rejected ? holds.rejected : null,
    active && (report.holds.paused || report.holds.requested) ? fill(holds.reasonLine, { reason: report.holds.entries.at(-1)?.reason ?? "—" }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className={`row-item${focused ? " is-focused" : ""}`} data-focus={`work:${report.id}`}>
      <div className="row-text">
        <strong>{type ?? report.title ?? copy.voiceDescription}</strong>
        <small>{[report.vehicle, photos, timing].filter(Boolean).join(" · ")}</small>
        {type && report.title ? <small dir="auto">{copy.fields.description}: {report.title}</small> : null}
        {participants ? <small>{participants}</small> : null}
        {holdFacts ? <small>{holdFacts}</small> : null}
        {report.voiceUrl ? <audio className="work-voice" controls preload="none" src={report.voiceUrl} aria-label={copy.fields.description} /> : null}
        {report.notesVoiceUrl ? <audio className="work-voice" controls preload="none" src={report.notesVoiceUrl} aria-label={copy.fields.notes} /> : null}
        {report.reviewNote ? <small>{fill(copy.reviewNote, { note: report.reviewNote })}</small> : null}
        {actions}
      </div>
      {active && report.holds.paused
        ? <span className="status sm tone-warning">{pausedLabel(report, messages, format)}</span>
        : <span className={`status sm ${STATUS_TONE[report.status]}`}>{copy.statuses[report.status]}</span>}
    </div>
  );
}
