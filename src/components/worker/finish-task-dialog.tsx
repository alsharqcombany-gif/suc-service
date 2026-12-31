"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, FlagIcon } from "@/components/fleet/modal-icons";
import { finishWorkTask } from "@/features/work/actions";
import { CONDITION_ITEMS, DAMAGE_NOTES_MAX, finishReadingsAsked, FUEL_LEVELS, isHandover, NOTES_MAX, photoRuleText, ODOMETER_MAX, PHOTO_PHASES, VOICE_MAX_BYTES, type WorkError, type WorkReport } from "@/features/work/model";
import { sendNotesVoice } from "@/features/work/send-notes-voice";
import { FormDraft } from "@/components/offline/form-draft";
import { useCanReopen, useLocalReport, useRecord } from "@/components/offline/use-local";
import type { Messages } from "@/i18n/types";
import { ReadingFields } from "./reading-fields";
import { TaskPhotoField, useTaskPhotos } from "./task-photos";
import { DescriptionComposer } from "./voice-recorder";

type Props = Readonly<{ messages: Messages; report: WorkReport | null; onClose: () => void; onFinished: (status: "pending" | "recorded", /** On this device only, for now. */ saved?: boolean) => void }>;

/**
 * "Finish task": the "after" photos, plus any "before" photos still missing
 * (each uploaded as soon as it is chosen, so a closed dialog loses nothing),
 * the readings the type asks for after the work, the inspection for handover types, and notes, written or recorded. Both sides must reach the
 * type's minimum; the server checks again and records the finish time and
 * the duration. With offline work on, it closes as soon as the finish is on the device; the photos are sent behind it, and
 * a refusal opens it again.
 */
export function FinishTaskDialog({ messages, report, onClose, onFinished }: Props) {
  const copy = messages.monitor.work;
  const [busy, setBusy] = useState(false);
  /** The task whose finish is on the device and not answered yet: its form is closed, not gone. */
  const [sendingId, setSendingId] = useState<string | null>(null);
  const sending = report !== null && report.id === sendingId;
  return (
    <FleetModal
      open={report !== null && !sending}
      keep={sending}
      onClose={onClose}
      titleId="worker-finish-task-title"
      title={copy.finishTitle}
      description={copy.finishDescription}
      wide
      busy={busy}
      icon={<FlagIcon />}
    >
      {report ? <FinishTaskForm key={report.id} messages={messages} report={report} onBusyChange={setBusy} onSending={(on) => setSendingId(on ? report.id : null)} onFinished={onFinished} onCancel={onClose} /> : null}
    </FleetModal>
  );
}

function FinishTaskForm({ messages, report: opened, onBusyChange, onSending, onFinished, onCancel }: Readonly<{ messages: Messages; report: WorkReport; onBusyChange: (busy: boolean) => void; onSending: (sending: boolean) => void; onFinished: Props["onFinished"]; onCancel: () => void }>) {
  const copy = messages.monitor.work;
  const record = useRecord();
  const canReopen = useCanReopen();
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const report = useLocalReport(opened);
  const inspection = copy.inspection;
  // The minimums the task started with (per side).
  const min = report.minPhotos;
  const handover = isHandover(report.taskType);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { counts, previews, uploading, addPhotos } = useTaskPhotos(report, messages, setError);
  // A recording is sent with the finish; one saved earlier is played here and can be deleted.
  const [voice, setVoice] = useState<Blob | null>(null);
  const [removed, setRemoved] = useState(false);
  /** The server has a recording: from before, or sent with a finish it then refused. */
  const [onServer, setOnServer] = useState(opened.notesVoiceUrl !== null);
  const [recording, setRecording] = useState(false);
  const [keptVoice, setKeptVoice] = useState<Readonly<{ voice: Blob }> | null>(null);
  const busy = saving || uploading !== null;
  const complete = counts.before >= min.before && counts.after >= min.after;

  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || recording) return;
    if (counts.before < min.before) return setError(copy.errors.beforePhotosRequired);
    if (counts.after < min.after) return setError(copy.errors.photosRequired);
    if (voice && voice.size > VOICE_MAX_BYTES) return setError(copy.errors.voiceTooLarge);
    const removeVoice = removed && !voice && onServer;
    const data = new FormData(event.currentTarget);
    const input = {
      // There is no text field while there is a recording.
      notes: data.get("notes") ?? "",
      odometerKm: data.get("odometerKm") ?? "",
      fuelLevel: data.get("fuelLevel") ?? "",
      damageNotes: data.get("damageNotes") ?? "",
      readings: Object.fromEntries([...data.entries()].filter(([name]) => name.startsWith("reading-")).map(([name, value]) => [name.slice(8), value])),
      condition: Object.fromEntries(CONDITION_ITEMS.map((item) => [item, data.get(`condition-${item}`) ?? ""])),
    };
    setSaving(true);
    setError(null);
    if (record) {
      const sent = await record([{ kind: "work.finish", entityId: report.id, payload: removeVoice ? { ...input, removeVoice } : input, files: voice ? [{ field: "voice", blob: voice, name: "voice" }] : [], label: report.vehicle }], { draft: `work.finish:${report.id}`, onStored: () => onSending(true), onForm: canReopen }).catch(() => null);
      // Another task's form took its place meanwhile.
      if (!here.current) return;
      onSending(false);
      setSaving(false);
      if (!sent?.ok && voice) setOnServer(true);
      if (!sent?.ok) return setError(sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as WorkError]);
      return onFinished(sent.result.status === "recorded" ? "recorded" : "pending", sent.saved);
    }
    const kept = voice || removeVoice ? await sendNotesVoice(report.id, voice) : null;
    if (kept && !kept.ok) {
      setSaving(false);
      return setError(copy.errors[kept.error]);
    }
    if (kept) setOnServer(voice !== null);
    const result = await finishWorkTask(report.id, input).catch(() => ({ ok: false as const, error: "failed" as const }));
    setSaving(false);
    if (!result.ok) return setError(copy.errors[result.error]);
    onFinished(result.status);
  }

  return (
    <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset" disabled={saving}>
        <FormDraft name={`work.finish:${report.id}`} state={{ voice, removed }} restore={(draft) => { setRemoved(draft.removed); if (draft.voice) setKeptVoice({ voice: draft.voice }); }} />
        {PHOTO_PHASES.map((phase) => (
          <TaskPhotoField
            key={phase}
            messages={messages}
            title={phase === "before" ? copy.dropTitleBefore : copy.dropTitleAfter}
            min={min[phase]}
            count={counts[phase]}
            previews={previews[phase]}
            hint={photoRuleText(min, copy, fill)}
            busyLabel={uploading?.phase === phase ? fill(copy.uploading, uploading) : null}
            disabled={saving}
            onFiles={(files) => void addPhotos(phase, files)}
          />
        ))}

        <ReadingFields messages={messages} phase="after" asked={finishReadingsAsked(report.readingRule, report.taskType)} before={report.readings?.before} />

        {handover ? (
          <fieldset className="work-inspection">
            <legend>{inspection.title}</legend>
            <div className="form-row">
              <label className="field">
                <span className="field-label">{inspection.odometer} <span className="required">*</span></span>
                <input className="input" name="odometerKm" type="number" inputMode="numeric" min={Number(report.readings?.before?.odometer ?? 0)} max={ODOMETER_MAX} step={1} required />
              </label>
              <label className="field">
                <span className="field-label">{inspection.fuel} <span className="required">*</span></span>
                <select className="select" name="fuelLevel" required defaultValue="">
                  <option value="" disabled>{messages.fleet.detail.choose}</option>
                  {FUEL_LEVELS.map((level) => <option key={level} value={level}>{inspection.fuelLevels[level]}</option>)}
                </select>
              </label>
            </div>
            <div className="field">
              <span className="field-label">{inspection.condition} <span className="required">*</span></span>
              <div className="work-condition-list">
                {CONDITION_ITEMS.map((item) => (
                  <div className="work-condition-item" key={item} role="radiogroup" aria-label={inspection.items[item]}>
                    <span>{inspection.items[item]}</span>
                    <label><input type="radio" name={`condition-${item}`} value="ok" required /> {inspection.ok}</label>
                    <label><input type="radio" name={`condition-${item}`} value="issue" /> {inspection.issue}</label>
                  </div>
                ))}
              </div>
            </div>
            <label className="field">
              <span className="field-label">{inspection.damageNotes}</span>
              <textarea className="textarea" name="damageNotes" rows={2} maxLength={DAMAGE_NOTES_MAX} />
            </label>
          </fieldset>
        ) : null}

        <div className="field">
          <span className="field-label" id="finish-task-notes-label">{copy.fields.notes}</span>
          <DescriptionComposer messages={messages} labelId="finish-task-notes-label" name="notes" required={false} maxLength={NOTES_MAX} placeholder={copy.notesPlaceholder} initialText={report.notes ?? ""}
            savedUrl={removed ? null : report.notesVoiceUrl} disabled={saving} onVoiceChange={(blob) => { setVoice(blob); if (!blob) setRemoved(true); }} onRecordingChange={setRecording} restored={keptVoice} />
        </div>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={busy || recording || !complete} aria-busy={saving || undefined}><FlagIcon />{saving ? copy.finishing : copy.finish}</button>
          <button className="btn secondary" type="button" onClick={onCancel} disabled={busy}><CancelIcon />{messages.fleet.common.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
