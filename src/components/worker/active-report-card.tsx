"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, ClockIcon, FlagIcon, PlayIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { editWorkTask } from "@/features/work/actions";
import { NOTES_MAX, participantNames, photoRuleText, taskTypeName, TITLE_MAX, type WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { TaskPhotoField, useTaskPhotos } from "./task-photos";
import { pausedLabel, type useTaskActions } from "./work-task-row";

/**
 * The Worker's active task, as large as the "Add new task" card (user request 2026-12-20): its
 * description, notes and final photos can be completed while working, then "Finish". "Higher-priority
 * task" pauses it for another one; a paused task is locked and offers to add that task instead.
 * `behind`: the first task this one goes before.
 */
export function ActiveReportCard({ report, behind, locale, messages, actions, addTask }: Readonly<{
  report: WorkReport;
  behind: WorkReport | null;
  locale: Locale;
  messages: Messages;
  actions: ReturnType<typeof useTaskActions>;
  addTask: ReactNode;
}>) {
  const copy = messages.monitor.work;
  const holds = messages.operations.hold;
  const format = formatters(locale);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, startSaving] = useTransition();
  const photos = useTaskPhotos(report, messages, setError);
  const nameOf = (task: WorkReport) => task.title ?? (task.taskType ? taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes) : copy.voiceDescription);
  const people = participantNames(report, copy.carWashChip);
  const titleId = `active-task-${report.id}`;
  const busy = saving || actions.pending || photos.uploading !== null;
  // More time for a higher-priority task is asked on the task it goes before.
  const asks = behind ?? report;
  const actionError = actions.error && (actions.error.id === report.id || actions.error.id === behind?.id) ? actions.error.message : null;

  /** Saves the description and notes, then runs `next` with the task as saved. */
  function save(form: HTMLFormElement, next?: (task: WorkReport) => void) {
    const data = new FormData(form);
    const title = String(data.get("title") ?? "").trim();
    const notes = String(data.get("notes") ?? "").trim();
    if (next && title === (report.title ?? "") && notes === (report.notes ?? "")) return next(report);
    setSaved(false);
    startSaving(async () => {
      const result = await editWorkTask(report.id, { title, notes }).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      setSaved(true);
      next?.({ ...report, title: title || null, notes: notes || null });
      router.refresh();
    });
  }

  async function addPhotos(files: File[]) {
    await photos.addPhotos("after", files);
    router.refresh();
  }

  const facts = [
    report.title && report.taskType ? taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes) : null, report.vehicle,
    fill(copy.inProgressSince, { time: format.time(report.startedAt) }),
    report.holds.count > 0 ? fill(holds.summary, { count: format.number(report.holds.count), minutes: format.number(report.holds.minutes) }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <article className="fleet-modal fleet-modal-wide task-modal active-task-card" aria-labelledby={titleId}>
      <ModalHeader titleId={titleId} title={nameOf(report)} description={<>{facts}{people.length > 0 ? <><br />{copy.fields.participants}: {new Intl.ListFormat(locale).format(people)}</> : null}</>} icon={<ClipboardIcon />} />
      <div className="modal-body">
        {behind ? (
          <p className={`notice ${behind.holds.paused ? "" : "tone-warning"}`} role="status">
            {fill(behind.holds.paused ? holds.behind : holds.over, { task: nameOf(behind) })}{behind.holds.paused ? ` ${pausedLabel(behind, messages, format)}.` : ""}
          </p>
        ) : null}
        {asks.holds.requested ? <p className="notice tone-warning" role="status">{holds.pending} · {fill(holds.reasonLine, { reason: asks.holds.entries.at(-1)?.reason ?? "—" })}</p>
          : asks.holds.rejected ? <p className="notice tone-danger" role="status">{holds.rejected}</p> : null}
        {report.holds.paused ? (
          <>
            <p className="notice tone-warning" role="status">{holds.locked} · {pausedLabel(report, messages, format)}. {holds.lockedHint}</p>
            {actionError ? <p className="notice tone-danger" role="alert">{actionError}</p> : null}
            <ModalActions>
              {addTask}
              <button type="button" className="btn secondary" onClick={() => actions.resume(report)} disabled={busy}><PlayIcon />{holds.resume}</button>
            </ModalActions>
          </>
        ) : (
          <form className="fleet-form" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); save(event.currentTarget); }} onChange={() => setSaved(false)} aria-busy={busy || undefined}>
            <fieldset className="fleet-fieldset" disabled={saving}>
              {report.voiceUrl ? <audio className="work-voice" controls preload="none" src={report.voiceUrl} aria-label={copy.voiceDescription} /> : null}
              <label className="field">
                <span className="field-label">{copy.fields.workPerformed}{report.voiceUrl ? null : <> <span className="required">*</span></>}</span>
                <input className="input" name="title" defaultValue={report.title ?? ""} required={!report.voiceUrl} minLength={2} maxLength={TITLE_MAX} dir="auto" autoComplete="off" />
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.notes}</span>
                <textarea className="textarea" name="notes" rows={2} defaultValue={report.notes ?? ""} maxLength={NOTES_MAX} dir="auto" />
              </label>
              <div className="form-actions">
                <button type="submit" className="btn secondary compact" disabled={busy} aria-busy={saving || undefined}><SaveIcon />{holds.edit}</button>
                {saved ? <small role="status">{holds.editSaved}</small> : null}
              </div>
              <TaskPhotoField messages={messages} title={copy.dropTitleAfter} min={report.minPhotos.after} count={photos.counts.after} previews={photos.previews.after} hint={photoRuleText(report.minPhotos, copy, fill)}
                busyLabel={photos.uploading ? fill(copy.uploading, photos.uploading) : null} disabled={busy} onFiles={(files) => void addPhotos(files)} />
              {error ?? actionError ? <p className="notice tone-danger" role="alert">{error ?? actionError}</p> : null}
              <ModalActions>
                <button type="button" className="btn primary" onClick={(event) => { const form = event.currentTarget.form; if (form?.reportValidity()) save(form, actions.finish); }} disabled={busy}><FlagIcon />{copy.finishAction}</button>
                {asks.holds.requested || asks.interrupts ? null : <button type="button" className="btn secondary" onClick={() => actions.askPause(asks)} disabled={busy}><ClockIcon />{asks.holds.priorityOpen ? holds.request : holds.add}</button>}
                <button type="button" className="btn secondary" onClick={() => void actions.cancel(report)} disabled={busy}><CancelIcon />{copy.cancelAction}</button>
              </ModalActions>
            </fieldset>
          </form>
        )}
      </div>
    </article>
  );
}
