"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { assignPersonShift } from "@/features/availability/actions";
import type { ShiftError, ShiftOption } from "@/features/availability/model";
import type { Messages } from "@/i18n/types";

/**
 * Admin branch page → a team member's profile: "Assign shift" / "Change shift" (user request 2026-12-22).
 * Offers the shifts the Admin defined; the server action authorizes `branches:manage` and checks the
 * person is on this branch's team.
 */
export function PersonShiftControl({ messages, branchId, userId, name, current, options }: Readonly<{
  messages: Messages;
  branchId: string;
  userId: string;
  name: string;
  /** The shift the person is on; null when none. */
  current: string | null;
  /** null: the shifts could not be loaded. */
  options: readonly ShiftOption[] | null;
}>) {
  const copy = messages.operations.shifts;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<ShiftError | null>(null);
  const [pending, startTransition] = useTransition();

  function show() {
    setError(null);
    setOpen(true);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const shiftId = new FormData(event.currentTarget).get("shift");
    setError(null);
    startTransition(async () => {
      const result = await assignPersonShift(branchId, userId, shiftId).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(result.error);
      setOpen(false);
      router.refresh();
    });
  }

  const choices = options ?? [];
  return (
    <>
      <button className="btn sm secondary" type="button" onClick={show} disabled={pending}><ClockIcon />{current ? copy.change : copy.assign}</button>
      <FleetModal open={open} onClose={() => setOpen(false)} titleId="person-shift-title" busy={pending} icon={<ClockIcon />} title={fill(copy.assignTitle, { name })}>
        {open ? (
          <form onSubmit={submit} aria-labelledby="person-shift-title" aria-busy={pending || undefined}>
            {options === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : choices.length === 0 ? <p className="notice tone-warning" role="status">{copy.assignNone}</p> : (
              <label className="field">
                <span className="field-label">{copy.assignLabel} <span className="required">*</span></span>
                <select className="input" name="shift" required defaultValue={current && choices.some((choice) => choice.id === current) ? current : ""} disabled={pending} aria-invalid={error === "notFound" || undefined}>
                  <option value="" disabled>{copy.assignPlaceholder}</option>
                  {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                </select>
                <span className="field-hint">{copy.assignNote}</span>
              </label>
            )}
            {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" disabled={pending || choices.length === 0}><SaveIcon />{pending ? copy.saving : copy.assignSave}</button>
              <button className="btn secondary" type="button" onClick={() => setOpen(false)} disabled={pending}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>
    </>
  );
}
