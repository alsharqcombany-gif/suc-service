"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { CancelIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { cancelWorkTask } from "@/features/work/actions";
import { finishedOnTime, participantNames, taskTypeName, type WorkReport, type WorkStatus } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FinishTaskDialog } from "./finish-task-dialog";
import { useViewOnly } from "@/components/layout/view-only";

const STATUS_TONE: Readonly<Record<WorkStatus, string>> = {
  in_progress: "tone-info",
  pending: "tone-warning",
  approved: "tone-success",
  rejected: "tone-danger",
  cancelled: "tone-neutral",
};

/**
 * Finish and cancel for the Worker's own task in progress, shared by the
 * dashboard and "My work". Returns the row actions and the dialog and toast to render.
 */
export function useTaskActions(messages: Messages) {
  const copy = messages.monitor.work;
  const router = useRouter();
  const toast = useToast();
  const [finishing, setFinishing] = useState<WorkReport | null>(null);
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

  function actions(report: WorkReport): ReactNode {
    if (report.status !== "in_progress" || viewOnly) return null;
    return (
      <>
        <div className="form-actions">
          <button type="button" className="btn primary compact" onClick={() => setFinishing(report)} disabled={pending}>{copy.finishAction}</button>
          <button type="button" className="btn compact" onClick={() => void cancel(report)} disabled={pending}>{copy.cancelAction}</button>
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
        onFinished={() => {
          setFinishing(null);
          toast.show(copy.finished);
          router.refresh();
        }}
      />
      {confirmNode}
      {toast.node}
    </>
  );

  return { actions, node };
}

/** One task: what it was, its details and timing, the reviewer's note, its status, and any actions. */
export function WorkTaskRow({ report, locale, messages, actions }: Readonly<{ report: WorkReport; locale: Locale; messages: Messages; actions?: ReactNode }>) {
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

  return (
    <div className="row-item">
      <div className="row-text">
        <strong>{report.title ?? type ?? copy.voiceDescription}</strong>
        <small>{[report.title ? type : null, report.vehicle, messages.monitor.difficulties[report.difficulty], photos, timing].filter(Boolean).join(" · ")}</small>
        {participants ? <small>{participants}</small> : null}
        {report.voiceUrl ? <audio className="work-voice" controls preload="none" src={report.voiceUrl} aria-label={copy.voiceDescription} /> : null}
        {report.reviewNote ? <small>{fill(copy.reviewNote, { note: report.reviewNote })}</small> : null}
        {actions}
      </div>
      <span className={`status sm ${STATUS_TONE[report.status]}`}>{copy.statuses[report.status]}</span>
    </div>
  );
}
