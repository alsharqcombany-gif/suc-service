"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { ClipboardIcon, ClockIcon, FlagIcon, PlayIcon } from "@/components/fleet/modal-icons";
import { editWorkTask } from "@/features/work/actions";
import { NOTES_MAX, participantNames, photoRuleText, taskTypeName, VOICE_MAX_BYTES, type WorkError, type WorkReport } from "@/features/work/model";
import type { NewOp } from "@/features/offline/client/db";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FaultReportButton } from "./fault-report-dialog";
import { StepRow } from "./start-task-steps";
import { TaskCountdown } from "./task-countdown";
import { TaskDescription } from "./task-description";
import { TaskPhotoField, useTaskPhotos } from "./task-photos";
import { DescriptionComposer } from "./voice-recorder";
import { pausedLabel, type useTaskActions } from "./work-task-row";
import { useContentText } from "@/components/i18n/content-text";
import { OnDevice } from "@/components/offline/on-device";
import { useRecord, useRefresh, type Sent } from "@/components/offline/use-local";
import type { LocalReport } from "@/features/offline/overlay";

/** Typing is saved after this pause (and when the field is left); a failed save is tried again after the longer one. */
const SAVE_DELAY_MS = 800;
const SAVE_RETRY_MS = 5_000;

type Kept = Readonly<{ ok: true }> | Readonly<{ ok: false; error: WorkError; message?: string }>;

/** Stores the recorded notes, or deletes it (null). */
async function sendNotesVoice(reportId: string, recording: Blob | null): Promise<{ ok: true; url: string | null } | { ok: false; error: WorkError }> {
  const data = new FormData();
  if (recording) data.set("voice", recording, "voice");
  try {
    const response = await fetch(`/api/work-reports/${reportId}/notes-voice`, { method: recording ? "POST" : "DELETE", body: recording ? data : undefined, credentials: "same-origin" });
    const body = (await response.json().catch(() => ({}))) as { error?: WorkError; url?: string | null };
    return response.ok ? { ok: true, url: body.url ?? null } : { ok: false, error: body.error ?? "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

/**
 * The Worker's active task, as large as the "Add new task" card (user request 2026-12-20): named by its
 * type, with the description read only (user request 2026-12-21); the notes (text or
 * recording) and final photos are completed while working and saved by themselves, then "Finish". "Higher-priority
 * task" pauses it for another one; a paused task is locked and offers to add that task instead. "Fault detected"
 * (2026-12-22) reports the vehicle to its maintenance supervisor.
 * `behind`: the first task this one goes before.
 */
export function ActiveReportCard({ report, behind, locale, messages, actions, addTask }: Readonly<{
  report: LocalReport;
  behind: WorkReport | null;
  locale: Locale;
  messages: Messages;
  actions: ReturnType<typeof useTaskActions>;
  addTask: ReactNode;
}>) {
  const tx = useContentText();
  const copy = messages.monitor.work;
  const holds = messages.operations.hold;
  const format = formatters(locale);
  const refresh = useRefresh();
  const record = useRecord();
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [finishing, setFinishing] = useState(false);
  const [storedVoice, setStoredVoice] = useState(report.notesVoiceUrl);
  // With offline work on, the recording on the device is part of the report itself.
  const voiceUrl = record ? report.notesVoiceUrl : storedVoice;
  const [recording, setRecording] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const unsavedVoice = useRef<Blob | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const stored = useRef({ notes: report.notes ?? "" });
  const saveTimer = useRef<number | undefined>(undefined);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => () => window.clearTimeout(saveTimer.current), []);
  const photos = useTaskPhotos(report, messages, setError);
  const nameOf = (task: WorkReport) => task.taskType ? tx(taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes)) : tx(task.title) ?? copy.voiceDescription;
  const people = participantNames(report, copy.carWashChip);
  const titleId = `active-task-${report.id}`;
  const busy = finishing || savingVoice || actions.pending || photos.uploading !== null;
  // More time for a higher-priority task is asked on the task it goes before.
  const asks = behind ?? report;
  const actionError = actions.error && (actions.error.id === report.id || actions.error.id === behind?.id) ? actions.error.message : null;

  /**
   * Saves the notes when they changed; one save at a time, in order. true: what is
   * typed is stored.
   */
  function save(): Promise<boolean> {
    window.clearTimeout(saveTimer.current);
    const next = saveQueue.current.then(() => saveNow());
    saveQueue.current = next;
    return next;
  }

  async function saveNow(): Promise<boolean> {
    const form = formRef.current;
    if (!form) return false;
    // There is no text field while a recording is shown.
    const notes = (form.elements.namedItem("notes") as HTMLTextAreaElement | null)?.value.trim() ?? "";
    if (notes === stored.current.notes) {
      setSaveError(null);
      return true;
    }
    setSaveState("saving");
    const result: Kept = record ? await keep([{ kind: "work.notes", entityId: report.id, payload: { notes }, label: notes.slice(0, 60) || report.vehicle }])
      : await editWorkTask(report.id, { notes }).catch(() => ({ ok: false as const, error: "failed" as const }));
    if (!result.ok) {
      setSaveState("idle");
      setSaveError(result.message ?? copy.errors[result.error]);
      // There is no save button to press again: a failed save (connection) is tried again by itself.
      if (result.error === "failed") saveLater(SAVE_RETRY_MS);
      return false;
    }
    stored.current = { notes };
    setSaveError(null);
    setSaveState("saved");
    return true;
  }

  /** Resolves once it is on the device: what was typed is safe then, and it is sent from there. A refusal is shown when it comes. */
  function keep(items: readonly NewOp[]): Promise<Kept> {
    return new Promise((resolve) => {
      void record!(items, { onStored: () => resolve({ ok: true }) }).catch((): Sent => ({ ok: false, error: "failed", details: null })).then((sent) => {
        if (sent.ok) return resolve({ ok: true });
        const error = (sent.error in copy.errors ? sent.error : "failed") as WorkError;
        setSaveState("idle");
        setSaveError(sent.message ?? copy.errors[error]);
        resolve({ ok: false, error, message: sent.message });
      });
    });
  }

  /** A new recording is stored at once, a deleted one removed; in order with the text saves. */
  function changeVoice(recording: Blob | null) {
    unsavedVoice.current = recording;
    setSaveError(null);
    if (recording || voiceUrl) void saveVoice();
  }

  function saveVoice(): Promise<boolean> {
    window.clearTimeout(saveTimer.current);
    const next = saveQueue.current.then(saveVoiceNow);
    saveQueue.current = next;
    return next;
  }

  async function saveVoiceNow(): Promise<boolean> {
    const recording = unsavedVoice.current;
    if (recording && recording.size > VOICE_MAX_BYTES) {
      setSaveError(copy.errors.voiceTooLarge);
      return false;
    }
    setSavingVoice(true);
    setSaveState("saving");
    const result: Kept & { url?: string | null } = record ? await keep([{ kind: "work.voice", entityId: report.id, files: recording ? [{ field: "voice", blob: recording, name: "voice" }] : [], label: report.vehicle }])
      : await sendNotesVoice(report.id, recording);
    setSavingVoice(false);
    if (!result.ok) {
      setSaveState("idle");
      setSaveError(result.message ?? copy.errors[result.error]);
      return false;
    }
    unsavedVoice.current = null;
    // The recording replaces the text.
    if (recording) stored.current = { notes: "" };
    setStoredVoice(result.url ?? null);
    setSaveError(null);
    setSaveState("saved");
    return true;
  }

  function saveLater(delay: number) {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void save(); }, delay);
  }

  function edited() {
    setSaveState("idle");
    saveLater(SAVE_DELAY_MS);
  }

  /** Finishes only with the latest notes stored. */
  async function finish() {
    if (!formRef.current?.reportValidity()) return;
    setFinishing(true);
    const ok = (unsavedVoice.current ? await saveVoice() : true) && await save();
    setFinishing(false);
    if (ok) actions.finish({ ...report, notes: stored.current.notes || null, notesVoiceUrl: voiceUrl });
  }

  async function addPhotos(files: File[]) {
    await photos.addPhotos("after", files);
    refresh(true);
  }

  const facts = [
    report.vehicle,
    report.holds.count > 0 ? fill(holds.summary, { count: format.number(report.holds.count), minutes: format.number(report.holds.minutes) }) : null,
  ].filter(Boolean).join(" · ");

  return (
    <article className="fleet-modal fleet-modal-wide task-modal active-task-card" aria-labelledby={titleId}>
      <ModalHeader titleId={titleId} title={nameOf(report)} description={<>{facts}{people.length > 0 ? <><br />{copy.fields.participants}: {new Intl.ListFormat(locale).format(people)}</> : null}</>} icon={<ClipboardIcon />} aside={<TaskCountdown report={report} locale={locale} messages={messages} />} />
      <div className="modal-body">
        {behind ? (
          <p className={`notice ${behind.holds.paused ? "" : "tone-warning"}`} role="status">
            {fill(behind.holds.paused ? holds.behind : holds.over, { task: nameOf(behind) })}{behind.holds.paused ? ` ${pausedLabel(behind, messages, format)}.` : ""}
          </p>
        ) : null}
        {asks.holds.requested ? <p className="notice tone-warning" role="status">{holds.pending} · {fill(holds.reasonLine, { reason: tx(asks.holds.entries.at(-1)?.reason) ?? messages.faults.report.voice })}</p>
          : asks.holds.rejected ? <p className="notice tone-danger" role="status">{holds.rejected}</p> : null}
        <TaskDescription label={copy.fields.description} text={tx(report.title)} voiceUrl={report.voiceUrl} voiceGone={report.voiceGone} messages={messages} />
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
          <>
            <form className="fleet-form" ref={formRef} onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={busy || undefined}>
              <fieldset className="fleet-fieldset">
                {/* The same rows as the "New task" form it was started from (user request 2026-12-29). */}
                <div className="task-rows">
                  <StepRow id={`notes-${report.id}`} title={copy.fields.notes}>
                    <DescriptionComposer messages={messages} labelId={`task-step-notes-${report.id}-title`} name="notes" required={false} maxLength={NOTES_MAX} placeholder={copy.notesPlaceholder}
                      initialText={report.notes ?? ""} savedUrl={voiceUrl} disabled={finishing || savingVoice} onVoiceChange={changeVoice} onTextChange={edited} onTextBlur={() => void save()} onRecordingChange={setRecording} />
                    <div className="task-step-status">
                      <small className="field-hint work-save-status" role="status">{saveState === "saving" ? holds.editSaving : saveState === "saved" ? holds.editSaved : null}</small>
                      <OnDevice record={report} />
                    </div>
                  </StepRow>
                  <StepRow id={`after-${report.id}`} title={copy.steps.takePhotosAfter} required={Boolean(report.minPhotos.after)}>
                    <TaskPhotoField messages={messages} title={copy.dropTitleAfter} min={report.minPhotos.after} count={photos.counts.after} previews={photos.previews.after} hint={photoRuleText(report.minPhotos, copy, fill)}
                      busyLabel={photos.uploading ? fill(copy.uploading, photos.uploading) : null} disabled={finishing || savingVoice || actions.pending} onFiles={(files) => void addPhotos(files)} />
                  </StepRow>
                </div>
                {saveError ? <p className="notice tone-danger" role="alert">{saveError}</p> : null}
                {error ?? actionError ? <p className="notice tone-danger" role="alert">{error ?? actionError}</p> : null}
              </fieldset>
            </form>
            {/* Outside the form: the fault dialog has a form of its own, and forms cannot be nested. */}
            <ModalActions>
              <button type="button" className="btn primary" onClick={() => void finish()} disabled={busy || recording} aria-busy={finishing || undefined}><FlagIcon />{copy.finishAction}</button>
              {asks.holds.requested || asks.interrupts ? null : <button type="button" className="btn secondary" onClick={() => actions.askPause(asks)} disabled={busy || recording}><ClockIcon />{asks.holds.priorityOpen ? holds.request : holds.add}</button>}
              {/* «اكتشاف عطل» (2026-12-22): hands the vehicle to the maintenance supervisor; only for a task on a vehicle. */}
              <FaultReportButton report={report} locale={locale} messages={messages} disabled={busy || recording} />
            </ModalActions>
          </>
        )}
      </div>
    </article>
  );
}
