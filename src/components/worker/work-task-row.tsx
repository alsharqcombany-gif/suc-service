"use client";

import { VoiceNote } from "@/components/media/voice-note";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { useToast } from "@/components/fleet/toast";
import { finishedOnTime, participantNames, taskTypeName, type WorkError, type WorkReport, type WorkStatus } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FinishTaskDialog } from "./finish-task-dialog";
import { useViewOnly } from "@/components/layout/view-only";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { finishWorkTask } from "@/features/work/actions";
import { holdWorkTask, resumeWorkTask } from "@/features/work/hold-actions";
import { sendHoldWithVoice } from "@/features/work/send-hold-voice";
import { HoldDialog } from "./hold-dialog";
import type { HoldError } from "@/features/work/holds";
import { AppealLine } from "./appeal-controls";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { useRecord, useRefresh } from "@/components/offline/use-local";
import type { LocalReport } from "@/features/offline/overlay";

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
  useSafeRefresh(HOLD_REFRESH_MS, { enabled: reports.some((report) => report.status === "in_progress" && (report.holds.paused || report.holds.requested)) });
}

/**
 * Finish and "higher-priority task" (pauses this one) for the Worker's own task in progress (cancel removed, user request 2026-12-23),
 * shared by the dashboard, "My work" and the active task card. Returns the row actions and the dialog
 * and toast to render. `onPaused`: the task is paused now, so the other one can be added.
 */
export function useTaskActions(messages: Messages, onPaused?: () => void) {
  const copy = messages.monitor.work;
  const holds = messages.operations.hold;
  const refresh = useRefresh();
  const record = useRecord();
  const offline = useOffline();
  const toast = useToast();
  const [finishing, setFinishing] = useState<WorkReport | null>(null);
  const [holding, setHolding] = useState<WorkReport | null>(null);
  const [openEnded, setOpenEnded] = useState(false);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [pending, startTransition] = useTransition();
  // Viewing another account: no finish (the server refuses writes there anyway).
  const viewOnly = useViewOnly();

  function changeHold(report: WorkReport, change: () => Promise<{ ok: true; outcome?: "granted" | "requested" } | { ok: false; error: HoldError }>) {
    startTransition(async () => {
      const result = await change().catch(() => ({ ok: false as const, error: "failed" as const }));
      setError(result.ok ? null : { id: report.id, message: holds.errors[result.error] });
      if (result.ok) setHolding(null);
      if (result.ok && result.outcome === "granted") onPaused?.();
      if (result.ok) toast.show(result.outcome === "requested" ? holds.requested : result.outcome === "granted" ? holds.added : holds.resumed);
      refresh();
    });
  }

  function finished(status: "pending" | "recorded", saved?: boolean) {
    setFinishing(null);
    // With a connection, photos still on their way need no word: the page already shows the task as finished.
    if (!saved) toast.show(status === "recorded" ? copy.recorded : copy.finished);
    else if (offline && !offline.state.online) toast.show(offline.copy.saved.toast);
    refresh(true);
  }

  /** Finished by the last photo (user request 2027-01-02), with nothing more to ask: no form. Refused: the task is back, with the reason. */
  async function finishNow(report: WorkReport) {
    setError(null);
    const input = { notes: report.notes ?? "" };
    const refused = (code: string, message?: string) => setError({ id: report.id, message: message ?? copy.errors[(code in copy.errors ? code : "failed") as WorkError] });
    if (record) {
      const sent = await record([{ kind: "work.finish", entityId: report.id, payload: input, label: report.vehicle }], { draft: `work.finish:${report.id}` }).catch(() => null);
      return sent?.ok ? finished(sent.result.status === "recorded" ? "recorded" : "pending", sent.saved) : refused(sent?.error ?? "failed", sent?.message);
    }
    const result = await finishWorkTask(report.id, input).catch(() => ({ ok: false as const, error: "failed" as const }));
    return result.ok ? finished(result.status) : refused(result.error);
  }

  /** The reason comes first; the hold starts (or is requested) when it is sent. */
  function sendHold(event: FormEvent<HTMLFormElement>, voice: Blob | null) {
    event.preventDefault();
    if (!holding || pending) return;
    const reason = new FormData(event.currentTarget).get("reason");
    changeHold(holding, () => voice ? sendHoldWithVoice("work", holding.id, openEnded, voice) : holdWorkTask(holding.id, reason, openEnded));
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
        onFinished={finished}
      />
      <HoldDialog open={holding !== null} title={holding?.holds.priorityOpen ? holds.request : holds.add} description={holds.startsNow}
        quarterHint={holding?.holds.needsApproval ? holds.quarterApproval : holds.quarterFree} openEndedHint={holds.openEndedHint} reasonPlaceholder={holds.reasonPlaceholder}
        openEnded={openEnded} onOpenEndedChange={setOpenEnded} error={holding && error?.id === holding.id ? error.message : null} pending={pending}
        onSubmit={sendHold} onClose={() => setHolding(null)} messages={messages} />
      {toast.node}
    </>
  );

  return { actions, node, pending, finish: setFinishing, finishNow, askPause, resume: (report: WorkReport) => changeHold(report, () => resumeWorkTask(report.id)), error };
}

/** "Paused until 2:30", or until the higher-priority task is done. */
export function pausedLabel(report: WorkReport, messages: Messages, format: ReturnType<typeof formatters>): string {
  const holds = messages.operations.hold;
  return report.holds.until ? fill(holds.onHold, { time: format.time(report.holds.until) }) : holds.onHoldOpen;
}

/** One task: what it was, its details and timing, the reviewer's note, its status, and any actions. */
export function WorkTaskRow({ report, locale, messages, actions, focused = false }: Readonly<{ report: LocalReport; locale: Locale; messages: Messages; actions?: ReactNode; /** Named by the link that opened the page (`?work=`). */ focused?: boolean }>) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const format = formatters(locale);
  const type = report.taskType ? tx(taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes)) : null;
  const timing = report.status === "in_progress" || report.status === "cancelled"
    ? fill(copy.inProgressSince, { time: format.time(report.startedAt) })
    : [report.durationMinutes ? fill(messages.monitor.durationValue, { minutes: format.number(report.durationMinutes) }) : null,
      report.autoClosed ? messages.monitor.autoClosed : finishedOnTime(report) === null ? null : finishedOnTime(report) ? messages.monitor.onTime : messages.monitor.late,
      report.autoClosed ? null : fill(messages.monitor.workerDashboard.completedAt, { time: format.time(report.completedAt) })].filter(Boolean).join(" · ");
  const photoTotal = (report.photoCounts?.before ?? report.beforePhotoUrls.length) + (report.photoCounts?.after ?? report.afterPhotoUrls.length);
  const photos = photoTotal > 0 ? fill(copy.photosCount, { count: format.number(photoTotal) }) : null;
  const people = participantNames(report, messages.monitor.work.carWashChip);
  const participants = people.length > 0 ? `${copy.fields.participants}: ${new Intl.ListFormat(locale).format(people)}` : null;

  const holds = messages.operations.hold;
  const active = report.status === "in_progress";
  const holdFacts = [
    report.holds.count > 0 ? fill(holds.summary, { count: format.number(report.holds.count), minutes: format.number(report.holds.minutes) }) : null,
    active && report.holds.requested ? holds.pending : active && report.holds.rejected ? holds.rejected : null,
    active && (report.holds.paused || report.holds.requested) ? fill(holds.reasonLine, { reason: tx(report.holds.entries.at(-1)?.reason) ?? messages.faults.report.voice }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <div className={`row-item${focused ? " is-focused" : ""}`} data-focus={`work:${report.id}`}>
      <div className="row-text">
        <strong>{type ?? tx(report.title) ?? copy.voiceDescription}</strong>
        <small>{[report.vehicle, photos, timing].filter(Boolean).join(" · ")}</small>
        {type && report.title ? <small dir="auto">{copy.fields.description}: {tx(report.title)}</small> : null}
        {participants ? <small>{participants}</small> : null}
        {holdFacts ? <small>{holdFacts}</small> : null}
        <VoiceNote url={report.voiceUrl} gone={report.voiceGone} label={copy.fields.description} messages={messages} />
        <VoiceNote url={report.notesVoiceUrl} gone={report.notesVoiceGone} label={copy.fields.notes} messages={messages} />
        {report.reviewNote ? <small>{fill(copy.reviewNote, { note: tx(report.reviewNote) })}</small> : null}
        {/* The Worker's appeal on the evaluation (2026-12-22): shown only inside AppealsProvider. */}
        <AppealLine report={report} messages={messages} />
        <OnDevice record={report} />
        {actions}
      </div>
      {active && report.holds.paused
        ? <span className="status sm tone-warning">{pausedLabel(report, messages, format)}</span>
        : report.transferred ? <span className="status sm tone-warning">{messages.faults.transferredStatus}</span>
          : <span className={`status sm ${STATUS_TONE[report.status]}`}>{copy.statuses[report.status]}</span>}
    </div>
  );
}
