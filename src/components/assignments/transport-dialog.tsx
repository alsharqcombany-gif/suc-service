"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useState, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, RouteIcon, SendIcon } from "@/components/fleet/modal-icons";
import { fill } from "@/components/fleet/format";
import { useToast } from "@/components/fleet/toast";
import { assignCardDriver } from "@/features/assignments/actions";
import { DESCRIPTION_MAX, type AssignmentError } from "@/features/assignments/model";
import type { TransportDriver } from "@/features/assignments/server";
import type { Messages } from "@/i18n/types";

type Purpose = "toWorkshop" | "fromWorkshop";

/**
 * إسناد سائق (Maintenance Supervisor, card page, 2026-12-10): assigns a Driver
 * of the supervisor's own branch to move this card's vehicle. The purpose
 * pre-fills an editable description; the server checks the card is open and
 * in scope and the Driver belongs to the supervisor's branch.
 */
export function AssignDriverButton({ cardId, cardNumber, plate, drivers, messages, defaultPurpose }: Readonly<{
  cardId: string;
  cardNumber: number;
  plate: string;
  /** null when the list could not be loaded. */
  drivers: readonly TransportDriver[] | null;
  messages: Messages;
  defaultPurpose: Purpose;
}>) {
  const copy = messages.assignments.transport;
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AssignmentError | null>(null);
  const [driverId, setDriverId] = useState("");
  const [purpose, setPurpose] = useState<Purpose>(defaultPurpose);
  const textFor = (value: Purpose) => fill(copy[value], { plate, number: String(cardNumber) });
  const [description, setDescription] = useState(() => textFor(defaultPurpose));

  function choosePurpose(value: Purpose) {
    // Replace the text only while it is still the generated one.
    if (description === textFor(purpose)) setDescription(textFor(value));
    setPurpose(value);
  }

  function close() {
    if (busy) return;
    setOpen(false);
    setError(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const driver = drivers?.find((candidate) => candidate.id === driverId);
    if (!driver) return setError("invalidAssignee");
    setBusy(true);
    setError(null);
    try {
      const input = { cardId, driverId, description };
      const result = await nowOrLater({ action: "tasks.assignDriver", args: [input], label: `${driver.name}: ${description}` }, () => assignCardDriver(input));
      if (!result.ok) return setError(result.error);
      setOpen(false);
      setDriverId("");
      setDescription(textFor(purpose));
      if (isLater(result)) return;
      toast.show(fill(copy.done, { name: driver.name }));
      router.refresh();
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn secondary" onClick={() => setOpen(true)}>{copy.button}</button>
      <FleetModal open={open} onClose={close} titleId="assign-driver-title" title={copy.title} description={copy.hint} busy={busy} icon={<RouteIcon />}>
        {open ? (
          <form className="fleet-form" onSubmit={submit} aria-busy={busy || undefined}>
            <fieldset className="fleet-fieldset" disabled={busy}>
              {drivers === null ? (
                <p className="notice tone-danger" role="alert">{messages.fleet.common.loadError}</p>
              ) : drivers.length === 0 ? (
                <p className="notice" role="status">{copy.noDrivers}</p>
              ) : (
                <label className="field">
                  <span className="field-label">{copy.driver} <span className="required">*</span></span>
                  <select className="select" name="driverId" required value={driverId} onChange={(event) => setDriverId(event.currentTarget.value)} aria-invalid={error === "invalidAssignee" || error === "notTeamMember" || undefined}>
                    <option value="" disabled>{copy.chooseDriver}</option>
                    {drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                  </select>
                </label>
              )}
              <div className="field">
                <span className="field-label" id="assign-driver-purpose">{copy.purpose}</span>
                <div className="work-condition-item" role="radiogroup" aria-labelledby="assign-driver-purpose">
                  {(["toWorkshop", "fromWorkshop"] as const).map((value) => (
                    <label key={value}>
                      <input type="radio" name="purpose" value={value} checked={purpose === value} onChange={() => choosePurpose(value)} /> {copy[`${value}Label`]}
                    </label>
                  ))}
                </div>
              </div>
              <label className="field">
                <span className="field-label">{copy.description} <span className="required">*</span></span>
                <textarea className="textarea" name="description" rows={3} required minLength={2} maxLength={DESCRIPTION_MAX} value={description} onChange={(event) => setDescription(event.currentTarget.value)} aria-invalid={error === "invalidDescription" || undefined} />
              </label>
              {error ? <p className="notice tone-danger" role="alert">{messages.assignments.errors[error]}</p> : null}
              <ModalActions>
                <button className="btn primary" type="submit" disabled={!drivers?.length} aria-busy={busy || undefined}><SendIcon />{busy ? copy.submitting : copy.submit}</button>
                <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.cancel}</button>
              </ModalActions>
            </fieldset>
          </form>
        ) : null}
      </FleetModal>
      {toast.node}
    </>
  );
}
