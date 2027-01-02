"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { FleetModal, ModalActions, ModalHeader } from "@/components/fleet/modal";
import { CheckIcon, ClipboardIcon, ClockIcon, EditIcon, FlagIcon, PlayIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { editWorkTask } from "@/features/work/actions";
import { finishReadingsAsked, isHandover, NOTES_MAX, participantNames, sideToPhotograph, taskTypeName, VOICE_MAX_BYTES, type PhotoPhase, type TaskTypeOption, type WorkError, type WorkReport } from "@/features/work/model";
import { sendNotesVoice } from "@/features/work/send-notes-voice";
import type { NewOp } from "@/features/offline/client/db";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FaultReportButton } from "./fault-report-dialog";
import { handOverLastPhoto, useHandedOverLastPhoto } from "./last-photo";
import { StepRow, TypePicker } from "./start-task-steps";
import { PhotoStage, SaidOver, useSaid } from "./task-card-photos";
import { TaskCountdown } from "./task-countdown";
import { TaskDescription } from "./task-description";
import { CheckIcon as TickIcon, PersonIcon } from "./task-icons";
import { useTaskPhotos } from "./task-photos";
import { DescriptionComposer } from "./voice-recorder";
import { pausedLabel, type useTaskActions } from "./work-task-row";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import { MicIcon } from "@/components/media/voice-icons";
import { useContentText } from "@/components/i18n/content-text";
import { useCanReopen, useRecord, useRefresh, type Sent } from "@/components/offline/use-local";
import type { LocalReport } from "@/features/offline/overlay";

/** Typing is saved after this pause (and when the field is left); a failed save is tried again after the longer one. */
const SAVE_DELAY_MS = 800;
const SAVE_RETRY_MS = 5_000;

type Kept = Readonly<{ ok: true }> | Readonly<{ ok: false; error: WorkError; message?: string }>;

/** A task that started this recently says so when its card opens. */
const JUST_STARTED_MS = 10_000;

/**
 * The Worker's active task: the "Add new task" card itself, going on in the same size and the same spot (user design,
 * 2027-01-02). Only the large place for a photo changes (user request 2027-01-02): what was the plate's asks for the car from the
 * front, and so on around it; the line of types stays, and no boxes of "before" and "after" come. Photos are saved as
 * they are taken. The last photo after the work finishes the task by itself (user request
 * 2027-01-02); what the type still asks for then (an inspection, readings) opens first. The buttons: finish, only when every photo is
 * there and the task is not finished (no photo asked for after the work, that form closed, or a refusal); a problem ("Fault detected", 2026-12-22, which reports the vehicle to its
 * maintenance supervisor, or a "higher-priority task", which pauses this one), who works on it (chosen before the start and never
 * changed), and the notes, written or recorded, which are saved by themselves.
 * A paused task is locked and offers to add the other task instead.
 * `behind`: the first task this one goes before. `taskTypes`: for the picture of the type.
 */
export function ActiveReportCard({ report, behind, locale, messages, actions, addTask, taskTypes }: Readonly<{
  report: LocalReport;
  behind: WorkReport | null;
  locale: Locale;
  messages: Messages;
  actions: ReturnType<typeof useTaskActions>;
  addTask: ReactNode;
  taskTypes?: readonly TaskTypeOption[] | null;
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
  const card = copy.card;
  const min = report.minPhotos;
  const { counts, uploading } = photos;
  /** The side pressed; until then, and again once that side is complete, the one whose turn it is. */
  const [pressed, setPressed] = useState<PhotoPhase | null>(null);
  const side = pressed ?? sideToPhotograph(counts, min);
  const complete = counts.before >= min.before && counts.after >= min.after;
  /** Without photos asked for after the work there is no last one: the person says when it is done. */
  const endsByItself = min.after > 0;
  const asksAtEnd = isHandover(report.taskType) || finishReadingsAsked(report.readingRule, report.taskType).length > 0;
  const missing = Math.max(0, min.before - counts.before) + Math.max(0, min.after - counts.after);
  const nothingOpen = useCanReopen();
  const [open, setOpen] = useState<"notes" | "problem" | null>(null);
  const [justStarted] = useState(() => report.startedAt !== null && Date.now() - Date.parse(report.startedAt) < JUST_STARTED_MS);
  /** The photos before the work are all there, and none after it yet: now the work itself. */
  const workNow = min.before > 0 && counts.before >= min.before && counts.after === 0 && side === "after";
  const said = useSaid(counts.before + counts.after, workNow ? card.workNow : card.captured, justStarted ? card.started : null);
  /** A side that asks for no photos has no turn: it is opened by a button. */
  const other = side === "before" ? "after" : "before";
  const types = taskTypes?.some((option) => option.key === report.taskType) ? taskTypes : null;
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

  /** Finishes only with the latest notes stored. `last`: by the last photo; there is no form when the type asks for nothing more. */
  async function finish(last = false) {
    if (!formRef.current?.reportValidity()) return;
    setFinishing(true);
    const ok = (unsavedVoice.current ? await saveVoice() : true) && await save();
    setFinishing(false);
    if (!ok) return;
    const task = { ...report, notes: stored.current.notes || null, notesVoiceUrl: voiceUrl };
    if (last && !formRef.current) return handOverLastPhoto(report.id);
    if (!last || asksAtEnd) return actions.finish(task);
    setFinishing(true);
    await actions.finishNow(task);
    setFinishing(false);
  }

  async function addPhotos(files: File[]) {
    const to = side;
    await photos.addPhotos(to, files);
    // The next photo goes where it is needed, whatever was pressed before.
    if (min[to] > 0 && counts[to] + files.length >= min[to]) setPressed(null);
    // Not over a window opened meanwhile (the notes, a problem): the button is there then.
    if (endsByItself && to === "after" && photos.isFull(to)) {
      // The server's page may have taken this card's place meanwhile, or this card have taken another's, whose photos before the work it does not count yet.
      if (!formRef.current || !photos.allTaken()) handOverLastPhoto(report.id);
      else if (nothingOpen()) return finish(true);
    }
    refresh(true);
  }

  useHandedOverLastPhoto(report.id, complete && !busy, () => { if (nothingOpen()) void finish(true); });

  const canPause = !(asks.holds.requested || asks.interrupts);
  const typeKey = report.taskType;

  return (
    <article className="fleet-modal fleet-modal-wide task-modal task-start-modal active-task-card" aria-labelledby={titleId}>
      <ModalHeader titleId={titleId} title={card.current} icon={<ClipboardIcon />} aside={<>{report.vehicle ? <strong className="task-head-plate"><bdi>{report.vehicle}</bdi></strong> : null}<TaskCountdown report={report} locale={locale} messages={messages} /></>} />
      <div className="modal-body">
        <form className="fleet-form task-form" ref={formRef} onSubmit={(event) => { event.preventDefault(); void save(); }} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset">
            <div className="task-scroll">
              {behind ? (
                <p className={`notice ${behind.holds.paused ? "" : "tone-warning"}`} role="status">
                  {fill(behind.holds.paused ? holds.behind : holds.over, { task: nameOf(behind) })}{behind.holds.paused ? ` ${pausedLabel(behind, messages, format)}.` : ""}
                </p>
              ) : null}
              {asks.holds.requested ? <p className="notice tone-warning" role="status">{holds.pending} · {fill(holds.reasonLine, { reason: tx(asks.holds.entries.at(-1)?.reason) ?? messages.faults.report.voice })}</p>
                : asks.holds.rejected ? <p className="notice tone-danger" role="status">{holds.rejected}</p> : null}
              {report.holds.paused ? <p className="notice tone-warning" role="status">{holds.locked} · {pausedLabel(report, messages, format)}. {holds.lockedHint}</p> : null}
              <TaskDescription label={copy.fields.description} text={tx(report.title)} voiceUrl={report.voiceUrl} voiceGone={report.voiceGone} messages={messages} />
              <div className="task-rows task-card-rows">
                <StepRow id={`type-${report.id}`} title={nameOf(report)}>
                  <SaidOver messages={messages} text={said}>
                    {types && typeKey ? <TypePicker messages={messages} locale={locale} types={types} chosen={typeKey} /> : (
                    <div className="task-chosen">
                      <span className="task-tile is-chosen">
                        <span className="task-tile-picture" aria-hidden="true">{typeKey ? <TaskTypeIcon type={typeKey} imageUrl={taskTypes?.find((option) => option.key === typeKey)?.imageUrl ?? null} /> : <ClipboardIcon />}</span>
                        <span className="task-tile-name">{nameOf(report)}</span>
                        <span className="task-tile-tick" aria-hidden="true"><TickIcon size={16} /></span>
                      </span>
                    </div>
                    )}
                  </SaidOver>
                </StepRow>
                {report.holds.paused ? null : (
                    <StepRow id={`photos-${report.id}`} title={side === "before" ? copy.steps.takePhotos : copy.steps.takePhotosAfter} required={min[side] > 0}>
                      <PhotoStage key={side} messages={messages} side={side} min={min[side]} count={counts[side]}                         note={min[side] === 0 ? copy.optional : workNow ? card.whenDone : endsByItself && missing === 1 ? card.lastPhoto : card.sides[side]}
                        otherSide={min.before === 0 || min.after === 0 ? { name: card.sides[other], open: () => setPressed(other) } : null}
                        busyLabel={finishing ? copy.finishing : uploading ? fill(copy.uploading, uploading) : null} disabled={finishing || savingVoice || actions.pending} onFiles={(files) => void addPhotos(files)} />
                    </StepRow>
                )}
              </div>
            </div>
            {saveError ? <p className="notice tone-danger" role="alert">{saveError}</p> : null}
            {error ?? actionError ? <p className="notice tone-danger" role="alert">{error ?? actionError}</p> : null}
          </fieldset>
          {/* Kept while closed: what is typed is read from it when it is saved. */}
          <FleetModal open={open === "notes"} keep onClose={() => { setOpen(null); void save(); }} busy={recording} titleId={`${titleId}-notes`} title={copy.fields.notes} icon={<EditIcon />} className="task-notes-modal">
            <span id={`${titleId}-notes-label`} className="sr-only">{copy.fields.notes}</span>
            <DescriptionComposer messages={messages} labelId={`${titleId}-notes-label`} name="notes" required={false} maxLength={NOTES_MAX} placeholder={copy.notesPlaceholder}
              initialText={report.notes ?? ""} savedUrl={voiceUrl} disabled={finishing || savingVoice} onVoiceChange={changeVoice} onTextChange={edited} onTextBlur={() => void save()} onRecordingChange={setRecording} />
            <small className="field-hint work-save-status" role="status">{saveState === "saving" ? holds.editSaving : saveState === "saved" ? holds.editSaved : null}</small>
            <ModalActions><button type="button" className="btn primary" disabled={recording} onClick={() => { setOpen(null); void save(); }}><CheckIcon />{card.ok}</button></ModalActions>
          </FleetModal>
        </form>
        {/* Outside the form: the fault dialog has a form of its own, and forms cannot be nested. */}
        {report.holds.paused ? (
          <ModalActions className="task-card-actions">
            {addTask}
            <button type="button" className="btn secondary" onClick={() => actions.resume(report)} disabled={busy}><PlayIcon />{holds.resume}</button>
          </ModalActions>
        ) : (
          <ModalActions className="task-card-actions">
            {complete && !finishing && !uploading ? <button type="button" className="btn primary" onClick={() => void finish()} disabled={busy || recording}><FlagIcon />{copy.finishAction}</button> : null}
            <button type="button" className="btn danger" onClick={() => setOpen("problem")} disabled={busy || recording || (!canPause && !report.vehicle)}><WarningIcon />{card.problem}</button>
            {/* Said only when there is someone: working alone needs no words, and looked like a button (user request 2027-01-02). */}
            {people.length > 0 ? (
              <span className="task-partners" title={new Intl.ListFormat(locale).format(people)}>
                <PersonIcon size={22} /><span>{people.length === 1 ? fill(copy.steps.withPerson, { name: people[0] }) : fill(card.withMany, { count: format.number(people.length) })}</span>
              </span>
            ) : null}
            <button type="button" className={`task-mic${report.notes || voiceUrl ? " has-notes" : ""}`} onClick={() => setOpen("notes")} disabled={finishing} aria-label={copy.fields.notes} title={copy.fields.notes}><MicIcon /></button>
          </ModalActions>
        )}
        {/* What is pressed here opens its own dialog, over this one for a fault. */}
        <FleetModal open={open === "problem"} onClose={() => setOpen(null)} titleId={`${titleId}-problem`} title={card.problemTitle} icon={<WarningIcon />} tone="danger" className="task-problem-modal">
          <div className="task-problem-choices">
            {/* «اكتشاف عطل» (2026-12-22): hands the vehicle to the maintenance supervisor; only for a task on a vehicle. */}
            <FaultReportButton report={report} locale={locale} messages={messages} disabled={busy || recording} onDone={() => setOpen(null)} />
            {canPause ? <button type="button" className="btn secondary" onClick={() => { setOpen(null); actions.askPause(asks); }} disabled={busy || recording}><ClockIcon />{asks.holds.priorityOpen ? holds.request : holds.add}</button> : null}
          </div>
        </FleetModal>
      </div>
    </article>
  );
}
