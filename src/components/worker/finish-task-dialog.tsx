"use client";

import { useEffect, useState, type FormEvent } from "react";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, FlagIcon } from "@/components/fleet/modal-icons";
import { finishWorkTask } from "@/features/work/actions";
import { CONDITION_ITEMS, DAMAGE_NOTES_MAX, finishReadingsAsked, FUEL_LEVELS, isHandover, NOTES_MAX, photoRuleText, ODOMETER_MAX, PHOTO_PHASES, type WorkError, type WorkReport } from "@/features/work/model";
import { FormDraft } from "@/components/offline/form-draft";
import { useLocalReport, useRecord } from "@/components/offline/use-local";
import type { Messages } from "@/i18n/types";
import { TaskDescription } from "./task-description";
import { ReadingFields } from "./reading-fields";
import { TaskPhotoField, useTaskPhotos } from "./task-photos";

type Props = Readonly<{ messages: Messages; report: WorkReport | null; onClose: () => void; onFinished: (status: "pending" | "recorded", /** On this device only, for now. */ saved?: boolean) => void }>;

/**
 * "Finish task": the "after" photos, plus any "before" photos still missing
 * (each uploaded as soon as it is chosen, so a closed dialog loses nothing),
 * the readings the type asks for after the work, the inspection for handover types, and notes. Both sides must reach the
 * type's minimum; the server checks again and records the finish time and
 * the duration.
 */
export function FinishTaskDialog({ messages, report, onClose, onFinished }: Props) {
  const copy = messages.monitor.work;
  const [busy, setBusy] = useState(false);
  return (
    <FleetModal
      open={report !== null}
      onClose={onClose}
      titleId="worker-finish-task-title"
      title={copy.finishTitle}
      description={copy.finishDescription}
      wide
      busy={busy}
      icon={<FlagIcon />}
    >
      {report ? <FinishTaskForm key={report.id} messages={messages} report={report} onBusyChange={setBusy} onFinished={onFinished} onCancel={onClose} /> : null}
    </FleetModal>
  );
}

function FinishTaskForm({ messages, report: opened, onBusyChange, onFinished, onCancel }: Readonly<{ messages: Messages; report: WorkReport; onBusyChange: (busy: boolean) => void; onFinished: Props["onFinished"]; onCancel: () => void }>) {
  const copy = messages.monitor.work;
  const record = useRecord();
  const report = useLocalReport(opened);
  const inspection = copy.inspection;
  // The minimums the task started with (per side).
  const min = report.minPhotos;
  const handover = isHandover(report.taskType);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { counts, previews, uploading, addPhotos } = useTaskPhotos(report, messages, setError);
  const busy = saving || uploading !== null;
  const complete = counts.before >= min.before && counts.after >= min.after;

  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (counts.before < min.before) return setError(copy.errors.beforePhotosRequired);
    if (counts.after < min.after) return setError(copy.errors.photosRequired);
    const data = new FormData(event.currentTarget);
    const input = {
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
      const sent = await record([{ kind: "work.finish", entityId: report.id, payload: input, label: report.vehicle }], { draft: `work.finish:${report.id}` }).catch(() => null);
      setSaving(false);
      if (!sent?.ok) return setError(sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as WorkError]);
      return onFinished(sent.result.status === "recorded" ? "recorded" : "pending", sent.saved);
    }
    const result = await finishWorkTask(report.id, input).catch(() => ({ ok: false as const, error: "failed" as const }));
    setSaving(false);
    if (!result.ok) return setError(copy.errors[result.error]);
    onFinished(result.status);
  }

  return (
    <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset" disabled={saving}>
        <FormDraft name={`work.finish:${report.id}`} />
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

        {/* Recorded notes are played; otherwise they are written. */}
        {report.notesVoiceUrl ? <TaskDescription label={copy.fields.notes} text={null} voiceUrl={report.notesVoiceUrl} messages={messages} /> : (
          <label className="field">
            <span className="field-label">{copy.fields.notes}</span>
            <textarea className="textarea" name="notes" rows={2} maxLength={NOTES_MAX} defaultValue={report.notes ?? ""} />
          </label>
        )}
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={busy || !complete} aria-busy={saving || undefined}><FlagIcon />{saving ? copy.finishing : copy.finish}</button>
          <button className="btn secondary" type="button" onClick={onCancel} disabled={busy}><CancelIcon />{messages.fleet.common.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
