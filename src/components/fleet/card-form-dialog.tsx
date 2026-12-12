"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { createMaintenanceCard, updateMaintenanceCard } from "@/features/maintenance/actions";
import { FAULT_TYPES, PRIORITIES, TRANSPORT_OPTIONS, type FaultType, type Priority, type Transport } from "@/features/maintenance/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import type { BranchOption, CenterOption } from "@/features/maintenance/server";
import type { FleetMessages } from "@/i18n/types";
import { fill, toDateInput, toLocalInput } from "./format";
import { FleetModal, ModalActions } from "./modal";
import { CancelIcon, EditIcon, PlusIcon, SaveIcon, WrenchIcon } from "./modal-icons";

const MAX_PHOTOS = 6;

export type EditableCard = Readonly<{
  id: string;
  updatedAt: string;
  plate: string;
  branchName: string;
  description: string | null;
  faultType: FaultType;
  priority: Priority;
  centerId: string | null;
  transportBy: Transport | null;
  expectedDurationHours: number | null;
  estimatedCost: number | null;
  actualCost: number | null;
  workshopEntryAt: string | null;
  followUpAfterHours: number | null;
  dueAt: string | null;
  technicians: readonly string[];
  notes: string | null;
}>;

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  /** Called after a successful save with a confirmation message and the card id. */
  onSaved: (message: string, cardId: string) => void;
  copy: FleetMessages;
  branches: readonly BranchOption[];
  centers: readonly CenterOption[];
  card?: EditableCard;
}>;

/** Uploads photos to a card through the existing maintenance-photos API; returns how many failed. */
async function uploadPhotos(cardId: string, files: readonly File[]): Promise<number> {
  let failed = 0;
  for (const file of files) {
    const form = new FormData();
    form.set("cardId", cardId);
    form.set("photo", file, file.name);
    try {
      const response = await fetch("/api/maintenance-photos", { method: "POST", body: form, credentials: "same-origin" });
      if (!response.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  return failed;
}

export function CardFormDialog({ open, onClose, onSaved, copy, branches, centers, card }: Props) {
  const form = copy.cardForm;
  const editing = card !== undefined;
  const [faultType, setFaultType] = useState<FaultType>(card?.faultType ?? "damage");
  const [kind, setKind] = useState<"" | "internal" | "external">("");
  const [centerId, setCenterId] = useState(card?.centerId ?? "");
  const [technicians, setTechnicians] = useState((card?.technicians ?? []).join("\n"));
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  // A card keeps showing a workshop that was deactivated after it was chosen.
  const currentCenter = card?.centerId && !centers.some((center) => center.id === card.centerId)
    ? [{ id: card.centerId, name: "—", kind: "external" as const, technicians: [], branchId: null }]
    : [];
  const centerChoices = [...currentCenter, ...centers].filter((center) => !kind || center.kind === kind || center.id === centerId);
  const selected = centers.find((center) => center.id === centerId);
  const internal = selected?.kind === "internal";

  function chooseCenter(value: string) {
    setCenterId(value);
    const center = centers.find((option) => option.id === value);
    if (center?.kind === "internal" && technicians.trim() === "" && center.technicians.length > 0) setTechnicians(center.technicians.join("\n"));
  }

  function choosePhotos(list: FileList | null) {
    const chosen = Array.from(list ?? []).filter((file) => file.size <= PHOTO_MAX_BYTES).slice(0, MAX_PHOTOS);
    setFiles(chosen);
    if (list && (list.length > MAX_PHOTOS || chosen.length < Math.min(list.length, MAX_PHOTOS))) setError(copy.detail.photoErrors.tooLarge);
  }

  function close() {
    if (pending) return;
    setError(null);
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    const values = { ...data, faultType, centerId, technicians };
    startTransition(async () => {
      if (editing) {
        const result = await updateMaintenanceCard(card.id, { ...values, updatedAt: card.updatedAt });
        if (!result.ok) return setError(copy.cardErrors[result.error]);
        setError(null);
        onSaved(copy.common.updatedToast, card.id);
        return;
      }
      const result = await createMaintenanceCard(values);
      if (!result.ok) return setError(copy.cardErrors[result.error]);
      const failed = files.length ? await uploadPhotos(result.value, files) : 0;
      setError(null);
      setFiles([]);
      onSaved(failed ? fill(form.photosFailed, { count: failed }) : form.created, result.value);
    });
  }

  return (
    <FleetModal
      open={open}
      onClose={close}
      titleId="fleet-card-form-title"
      title={editing ? form.editTitle : form.createTitle}
      description={editing ? form.editDescription : form.createDescription}
      wide
      busy={pending}
      icon={editing ? <EditIcon /> : <WrenchIcon />}
    >
      <form className="fleet-form" onSubmit={submit} aria-busy={pending || undefined}>
        <fieldset className="fleet-form-section">
          <legend>{form.infoSection}</legend>
          <div className="form-row">
            {editing ? (
              <>
                <div className="field"><span className="field-label">{form.plate}</span><strong className="fleet-static">{card.plate}</strong></div>
                <div className="field"><span className="field-label">{form.branch}</span><strong className="fleet-static">{card.branchName}</strong></div>
              </>
            ) : (
              <>
                <label className="field">
                  <span className="field-label">{form.plate} <span className="required">*</span></span>
                  <input className="input" name="plate" required minLength={2} maxLength={20} placeholder={form.platePlaceholder} autoComplete="off" />
                  <span className="hint">{form.plateHint}</span>
                </label>
                <label className="field">
                  <span className="field-label">{form.branch} <span className="required">*</span></span>
                  <select className="select" name="branchId" required defaultValue="">
                    <option value="" disabled>{form.chooseBranch}</option>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </select>
                </label>
              </>
            )}
          </div>
          <label className="field">
            <span className="field-label">{form.description} <span className="required">*</span></span>
            <textarea className="textarea" name="description" required minLength={2} maxLength={4000} rows={3} placeholder={form.descriptionPlaceholder} defaultValue={card?.description ?? ""} />
          </label>
          {!editing ? (
            <div className="field">
              <span className="field-label">{form.photos}</span>
              <div className="fleet-upload-row">
                <button className="btn secondary" type="button" onClick={() => fileRef.current?.click()}>▧ {form.addPhotos}</button>
                <span className="hint">{files.length ? fill(form.photosSelected, { count: files.length }) : form.photosHint}</span>
              </div>
              <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(event) => choosePhotos(event.currentTarget.files)} />
            </div>
          ) : null}
        </fieldset>

        <fieldset className="fleet-form-section">
          <legend>{form.faultSection}</legend>
          <div className="option-grid fleet-choice-row" role="group" aria-label={form.faultSection}>
            {FAULT_TYPES.map((value) => (
              <button key={value} type="button" aria-pressed={faultType === value} onClick={() => setFaultType(value)}>{copy.faultTypes[value]}</button>
            ))}
          </div>
        </fieldset>

        <fieldset className="fleet-form-section">
          <legend>{form.workshopSection}</legend>
          <div className="form-row">
            <label className="field">
              <span className="field-label">{form.workshopKind}</span>
              <select className="select" value={kind} onChange={(event) => setKind(event.currentTarget.value as typeof kind)}>
                <option value="">{form.anyKind}</option>
                <option value="internal">{copy.workshopKinds.internal}</option>
                <option value="external">{copy.workshopKinds.external}</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">{form.workshop}</span>
              <select className="select" value={centerId} onChange={(event) => chooseCenter(event.currentTarget.value)}>
                <option value="">{form.noWorkshop}</option>
                {centerChoices.map((center) => <option key={center.id} value={center.id}>{center.name} · {copy.workshopKinds[center.kind]}</option>)}
              </select>
            </label>
          </div>
        </fieldset>

        <fieldset className="fleet-form-section">
          <legend>{form.estimatesSection}</legend>
          <div className="form-row">
            <label className="field">
              <span className="field-label">{form.transport}</span>
              <select className="select" name="transportBy" defaultValue={card?.transportBy ?? ""}>
                <option value="">{form.noTransport}</option>
                {TRANSPORT_OPTIONS.map((value) => <option key={value} value={value}>{copy.transport[value]}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{form.priority}</span>
              <select className="select" name="priority" defaultValue={card?.priority ?? "medium"}>
                {PRIORITIES.map((value) => <option key={value} value={value}>{copy.priorities[value]}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{form.duration}</span>
              <input className="input" name="expectedDurationHours" type="number" min={0.5} max={10000} step={0.5} inputMode="decimal" defaultValue={card?.expectedDurationHours ?? ""} />
            </label>
            <label className="field">
              <span className="field-label">{form.cost}</span>
              <input className="input" name="estimatedCost" type="number" min={0} step={0.01} inputMode="decimal" defaultValue={card?.estimatedCost ?? ""} />
            </label>
            {editing ? (
              <label className="field">
                <span className="field-label">{form.actualCost}</span>
                <input className="input" name="actualCost" type="number" min={0} step={0.01} inputMode="decimal" defaultValue={card?.actualCost ?? ""} />
              </label>
            ) : null}
            <label className="field">
              <span className="field-label">{form.entry}</span>
              <input className="input" name="workshopEntryAt" type="datetime-local" defaultValue={toLocalInput(card?.workshopEntryAt ?? null)} />
            </label>
            <label className="field">
              <span className="field-label">{form.followUp}</span>
              <input className="input" name="followUpAfterHours" type="number" min={1} max={720} step={1} placeholder={form.followUpPlaceholder} defaultValue={card?.followUpAfterHours ?? ""} />
            </label>
            <label className="field">
              <span className="field-label">{form.due}</span>
              <input className="input" name="dueAt" type="date" defaultValue={toDateInput(card?.dueAt ?? null)} />
            </label>
          </div>
          <label className="field">
            <span className="field-label">
              {form.technicians}{internal ? <span className="required"> *</span> : null}
              <span className="hint">{internal ? form.techniciansHintInternal : form.techniciansHintExternal}</span>
            </span>
            <textarea className="textarea" rows={3} value={technicians} onChange={(event) => setTechnicians(event.currentTarget.value)} required={internal} placeholder={form.techniciansPlaceholder} />
          </label>
          <label className="field">
            <span className="field-label">{form.notes}</span>
            <textarea className="textarea" name="notes" rows={2} maxLength={2000} defaultValue={card?.notes ?? ""} />
          </label>
          <p className="hint fleet-hint">{form.timesNote}</p>
        </fieldset>

        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={pending} aria-busy={pending || undefined}>{editing ? <SaveIcon /> : <PlusIcon />}{pending ? copy.common.saving : editing ? form.update : form.create}</button>
          <button className="btn secondary" type="button" onClick={close} disabled={pending}><CancelIcon />{copy.common.cancel}</button>
        </ModalActions>
      </form>
    </FleetModal>
  );
}
