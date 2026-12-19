"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, FlagIcon } from "@/components/fleet/modal-icons";
import { finishWorkTask } from "@/features/work/actions";
import { CONDITION_ITEMS, DAMAGE_NOTES_MAX, FUEL_LEVELS, isHandover, NOTES_MAX, photoRuleText, ODOMETER_MAX, PHOTO_PHASES, type PhotoPhase, type WorkReport } from "@/features/work/model";
import type { Messages } from "@/i18n/types";
import { TaskPhotoField, uploadTaskPhoto } from "./task-photos";
import { compressImage } from "@/components/media/compress-image";

type Props = Readonly<{ messages: Messages; report: WorkReport | null; onClose: () => void; onFinished: () => void }>;

/**
 * "Finish task": the "after" photos, plus any "before" photos still missing
 * (each uploaded as soon as it is chosen, so a closed dialog loses nothing),
 * the inspection for handover types, and notes. Both sides must reach the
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

function FinishTaskForm({ messages, report, onBusyChange, onFinished, onCancel }: Readonly<{ messages: Messages; report: WorkReport; onBusyChange: (busy: boolean) => void; onFinished: () => void; onCancel: () => void }>) {
  const copy = messages.monitor.work;
  const inspection = copy.inspection;
  // The minimums the task started with (per side).
  const min = report.minPhotos;
  const handover = isHandover(report.taskType);
  const [counts, setCounts] = useState<Record<PhotoPhase, number>>({ before: report.beforePhotoUrls.length, after: report.afterPhotoUrls.length });
  const [previews, setPreviews] = useState<Record<PhotoPhase, string[]>>({ before: report.beforePhotoUrls, after: report.afterPhotoUrls });
  const [uploading, setUploading] = useState<{ phase: PhotoPhase; done: number; total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const localUrls = useRef<string[]>([]);
  const busy = saving || uploading !== null;
  const complete = counts.before >= min.before && counts.after >= min.after;

  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => () => localUrls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  async function addPhotos(phase: PhotoPhase, files: File[]) {
    setError(null);
    setUploading({ phase, done: 0, total: files.length });
    for (const [index, file] of files.entries()) {
      const blob = await compressImage(file).catch(() => null);
      if (!blob) {
        setError(copy.errors.invalidFile);
        setUploading({ phase, done: index + 1, total: files.length });
        continue;
      }
      const result = await uploadTaskPhoto(report.id, phase, blob);
      if (!result.ok) {
        setError(copy.errors[result.error]);
        if (result.error === "notActive" || result.error === "tooManyPhotos") break;
      } else {
        const url = URL.createObjectURL(blob);
        localUrls.current.push(url);
        setCounts((current) => ({ ...current, [phase]: result.count }));
        setPreviews((current) => ({ ...current, [phase]: [...current[phase], url] }));
      }
      setUploading({ phase, done: index + 1, total: files.length });
    }
    setUploading(null);
  }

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
      condition: Object.fromEntries(CONDITION_ITEMS.map((item) => [item, data.get(`condition-${item}`) ?? ""])),
    };
    setSaving(true);
    setError(null);
    const result = await finishWorkTask(report.id, input).catch(() => ({ ok: false as const, error: "failed" as const }));
    setSaving(false);
    if (!result.ok) return setError(copy.errors[result.error]);
    onFinished();
  }

  return (
    <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
      <fieldset className="fleet-fieldset" disabled={saving}>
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
            disabled={busy}
            onFiles={(files) => void addPhotos(phase, files)}
          />
        ))}

        {handover ? (
          <fieldset className="work-inspection">
            <legend>{inspection.title}</legend>
            <div className="form-row">
              <label className="field">
                <span className="field-label">{inspection.odometer} <span className="required">*</span></span>
                <input className="input" name="odometerKm" type="number" inputMode="numeric" min={0} max={ODOMETER_MAX} step={1} required />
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

        <label className="field">
          <span className="field-label">{copy.fields.notes}</span>
          <textarea className="textarea" name="notes" rows={2} maxLength={NOTES_MAX} />
        </label>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={busy || !complete} aria-busy={saving || undefined}><FlagIcon />{saving ? copy.finishing : copy.finish}</button>
          <button className="btn secondary" type="button" onClick={onCancel} disabled={busy}><CancelIcon />{messages.fleet.common.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
