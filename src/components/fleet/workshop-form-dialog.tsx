"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useState, useTransition, type FormEvent } from "react";
import { saveWorkshop } from "@/features/workshops/actions";
import type { WorkshopKind, WorkshopSummary } from "@/features/workshops/model";
import type { BranchOption } from "@/features/maintenance/server";
import type { FleetMessages } from "@/i18n/types";
import { formatPhone } from "@/lib/phone";
import { phoneCaret } from "@/components/people/phone-caret";
import { FleetModal, ModalActions } from "./modal";
import { BranchIcon, CancelIcon, EditIcon, PlusIcon, SaveIcon } from "./modal-icons";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  onSaved: (message: string, id: string) => void;
  copy: FleetMessages;
  branches: readonly BranchOption[];
  workshop?: WorkshopSummary;
}>;

export function WorkshopFormDialog({ open, onClose, onSaved, copy, branches, workshop }: Props) {
  const tx = useContentText();
  const form = copy.workshopForm;
  const editing = workshop !== undefined;
  const [kind, setKind] = useState<WorkshopKind>(workshop?.kind ?? "external");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // A workshop keeps a branch that was deactivated after it was chosen.
  const branchChoices = workshop?.branchId && !branches.some((branch) => branch.id === workshop.branchId)
    ? [{ id: workshop.branchId, name: tx(workshop.branchName) ?? "—" }, ...branches]
    : branches;

  function close() {
    if (pending) return;
    setError(null);
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    startTransition(async () => {
      const input = { ...data, kind, updatedAt: workshop?.updatedAt };
      const result = await nowOrLater({ action: "workshops.save", args: [workshop?.id ?? null, input], entityId: workshop?.id, label: String(data.name ?? "") }, () => saveWorkshop(workshop?.id ?? null, input)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.workshopErrors[result.error]);
      setError(null);
      if (isLater(result)) return onClose();
      onSaved(editing ? form.updated : form.created, result.value);
    });
  }

  const internal = kind === "internal";
  return (
    <FleetModal
      open={open}
      onClose={close}
      titleId="fleet-workshop-form-title"
      title={editing ? form.editTitle : form.createTitle}
      description={editing ? form.editDescription : form.createDescription}
      wide
      busy={pending}
      icon={editing ? <EditIcon /> : <BranchIcon />}
    >
      <form className="fleet-form" onSubmit={submit} aria-busy={pending || undefined}>
        <div className="form-row">
          <label className="field">
            <span className="field-label">{form.name} <span className="required">*</span></span>
            <input className="input" name="name" required minLength={2} maxLength={150} defaultValue={workshop?.name ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.kind}</span>
            <select className="select" value={kind} onChange={(event) => setKind(event.currentTarget.value as WorkshopKind)}>
              <option value="external">{copy.workshopKinds.external}</option>
              <option value="internal">{copy.workshopKinds.internal}</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">{form.branch}</span>
            <select className="select" name="branchId" defaultValue={workshop?.branchId ?? ""}>
              <option value="">{form.noBranch}</option>
              {branchChoices.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field-label">{form.address}</span>
            <input className="input" name="address" maxLength={200} defaultValue={workshop?.address ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.contactName}</span>
            <input className="input" name="contactName" maxLength={100} defaultValue={workshop?.contactName ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.contactPhone}</span>
            <input className="input" name="contactPhone" type="tel" dir="ltr" maxLength={20} pattern="\+?[0-9 \(\)\-]{6,20}" placeholder="+966 5XXXXXXXX" defaultValue={workshop?.contactPhone ?? ""} {...phoneCaret} onBlur={(event) => { event.currentTarget.value = formatPhone(event.currentTarget.value); }} />
          </label>
        </div>
        <label className="field">
          <span className="field-label">
            {form.technicians}{internal ? <span className="required"> *</span> : null}
            <span className="hint">{internal ? form.techniciansHintInternal : form.techniciansHintExternal}</span>
          </span>
          <textarea className="textarea" name="technicians" rows={3} required={internal} placeholder={form.techniciansPlaceholder} defaultValue={(workshop?.technicians ?? []).join("\n")} />
        </label>
        <label className="field">
          <span className="field-label">{form.notes}</span>
          <textarea className="textarea" name="notes" rows={2} maxLength={2000} defaultValue={workshop?.notes ?? ""} />
        </label>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={pending} aria-busy={pending || undefined}>{editing ? <SaveIcon /> : <PlusIcon />}{pending ? copy.common.saving : editing ? form.update : form.create}</button>
          <button className="btn secondary" type="button" onClick={close} disabled={pending}><CancelIcon />{copy.common.cancel}</button>
        </ModalActions>
      </form>
    </FleetModal>
  );
}
