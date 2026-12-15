"use client";

import { useState, useTransition, type FormEvent } from "react";
import { saveCarWash } from "@/features/car-washes/actions";
import type { CarWash } from "@/features/car-washes/model";
import type { CarWashesMessages } from "@/i18n/types";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, EditIcon, PlusIcon, SaveIcon } from "@/components/fleet/modal-icons";

type Props = Readonly<{
  open: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
  copy: CarWashesMessages;
  /** Editing this car wash; omitted to add one. */
  carWash?: CarWash;
}>;

export function CarWashFormDialog({ open, onClose, onSaved, copy, carWash }: Props) {
  const form = copy.form;
  const editing = carWash !== undefined;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function close() {
    if (pending) return;
    setError(null);
    onClose();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    startTransition(async () => {
      const result = await saveCarWash(carWash?.id ?? null, { ...data, updatedAt: carWash?.updatedAt });
      if (!result.ok) return setError(copy.errors[result.error]);
      setError(null);
      onSaved(editing ? form.updated : form.created);
    });
  }

  return (
    <FleetModal
      open={open}
      onClose={close}
      titleId="car-wash-form-title"
      title={editing ? form.editTitle : form.createTitle}
      description={editing ? form.editDescription : form.createDescription}
      wide
      busy={pending}
      icon={editing ? <EditIcon /> : <PlusIcon />}
    >
      <form className="fleet-form" onSubmit={submit} aria-busy={pending || undefined}>
        <div className="form-row">
          <label className="field">
            <span className="field-label">{form.name} <span className="required">*</span></span>
            <input className="input" name="name" required minLength={2} maxLength={150} defaultValue={carWash?.name ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.address}</span>
            <input className="input" name="address" maxLength={200} defaultValue={carWash?.address ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.contactName}</span>
            <input className="input" name="contactName" maxLength={100} defaultValue={carWash?.contactName ?? ""} />
          </label>
          <label className="field">
            <span className="field-label">{form.contactPhone}</span>
            <input className="input" name="contactPhone" type="tel" dir="ltr" maxLength={20} pattern="\+?[0-9 \(\)\-]{6,20}" defaultValue={carWash?.contactPhone ?? ""} />
          </label>
        </div>
        <label className="field">
          <span className="field-label">{form.notes}</span>
          <textarea className="textarea" name="notes" rows={3} maxLength={2000} placeholder={form.notesPlaceholder} defaultValue={carWash?.notes ?? ""} />
        </label>
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" disabled={pending} aria-busy={pending || undefined}>{editing ? <SaveIcon /> : <PlusIcon />}{pending ? form.saving : editing ? form.update : form.create}</button>
          <button className="btn secondary" type="button" onClick={close} disabled={pending}><CancelIcon />{form.cancel}</button>
        </ModalActions>
      </form>
    </FleetModal>
  );
}
