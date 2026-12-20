"use client";

import { useState, useTransition, type FormEvent } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, SaveIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { assignShift } from "@/features/availability/actions";
import type { ShiftError, ShiftSchedule } from "@/features/availability/model";
import type { BranchTeamMember } from "@/features/assignments/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Weekday names, Sunday first (2026-12-20 is a Sunday). */
function dayNames(locale: Locale): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return DAYS.map((day) => format.format(new Date(Date.UTC(2026, 11, 20 + day))));
}

/** "08:00–16:00" (and the second period), or "No shift". */
function hours(shift: ShiftSchedule | null, none: string): string {
  if (!shift) return none;
  return [`${shift.starts}–${shift.ends}`, shift.secondStarts ? `${shift.secondStarts}–${shift.secondEnds}` : null].filter(Boolean).join(" · ");
}

/**
 * Shift schedules of a branch's Workers and Drivers (Admin, branch page; user request 2026-12-20).
 * The schedule alone decides when a person is Working; the server checks the form again.
 */
export function ShiftDialog({ open, team, locale, messages, onClose, onSaved }: Readonly<{
  open: boolean;
  team: readonly BranchTeamMember[];
  locale: Locale;
  messages: Messages;
  onClose: () => void;
  /** Called with the confirmation to show. */
  onSaved: (message: string) => void;
}>) {
  const copy = messages.operations.shifts;
  const [personId, setPersonId] = useState("");
  const [pending, startTransition] = useTransition();
  const staff = team.filter((member) => member.role === "worker" || member.role === "driver");
  const person = staff.find((member) => member.id === personId) ?? null;

  function close() {
    if (pending) return;
    setPersonId("");
    onClose();
  }

  return (
    <FleetModal open={open} onClose={close} titleId="shift-dialog-title" title={copy.title} description={copy.description} busy={pending} icon={<ClockIcon />}>
      {open ? staff.length === 0 ? <p className="empty-state">{copy.empty}</p> : (
        <div className="fleet-form">
          <label className="field">
            <span className="field-label">{copy.person} <span className="required">*</span></span>
            <select className="select" value={personId} onChange={(event) => setPersonId(event.currentTarget.value)} disabled={pending}>
              <option value="" disabled>{copy.choose}</option>
              {staff.map((member) => <option key={member.id} value={member.id}>{[member.name, messages.assignments.roles[member.role!], hours(member.shift, copy.noShift)].join(" · ")}</option>)}
            </select>
          </label>
          {/* Mounted per person, so the form starts from that person's schedule. */}
          {person ? (
            <ShiftForm key={person.id} person={person} locale={locale} messages={messages} pending={pending} start={startTransition} onCancel={close}
              onSaved={(message) => { setPersonId(""); onSaved(message); }} />
          ) : null}
        </div>
      ) : null}
    </FleetModal>
  );
}

function ShiftForm({ person, locale, messages, pending, start, onCancel, onSaved }: Readonly<{
  person: BranchTeamMember;
  locale: Locale;
  messages: Messages;
  pending: boolean;
  start: (run: () => Promise<void>) => void;
  onCancel: () => void;
  onSaved: (message: string) => void;
}>) {
  const copy = messages.operations.shifts;
  const names = dayNames(locale);
  const saved = person.shift;
  const [days, setDays] = useState<readonly number[]>(saved?.days ?? []);
  const [split, setSplit] = useState(Boolean(saved?.secondStarts));
  const [error, setError] = useState<ShiftError | null>(null);

  function send(shift: unknown, done: string) {
    start(async () => {
      const result = await assignShift(person.id, shift).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(result.error);
      onSaved(done.replace("{name}", person.name));
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    send({ days, starts: values.starts, ends: values.ends, secondStarts: split ? values.secondStarts : null, secondEnds: split ? values.secondEnds : null }, copy.saved);
  }

  const time = (name: string, label: string, value: string | null | undefined) => (
    <label className="field">
      <span className="field-label">{label} <span className="required">*</span></span>
      <input className="input" type="time" name={name} required defaultValue={value ?? ""} aria-invalid={error === "invalidHours" || undefined} />
    </label>
  );

  return (
    <form onSubmit={submit} aria-busy={pending || undefined}>
      <fieldset className="fleet-fieldset" disabled={pending}>
        <div className="field">
          <span className="field-label" id="shift-days-label">{copy.days} <span className="required">*</span></span>
          <div className="shift-days" role="group" aria-labelledby="shift-days-label">
            {DAYS.map((day) => (
              <label key={day}>
                <input type="checkbox" checked={days.includes(day)} onChange={(event) => setDays(event.currentTarget.checked ? [...days, day] : days.filter((value) => value !== day))} /> {names[day]}
              </label>
            ))}
          </div>
        </div>
        <div className="shift-hours">
          {time("starts", copy.starts, saved?.starts)}
          {time("ends", copy.ends, saved?.ends)}
        </div>
        <small className="field-hint">{copy.endsHint}</small>
        <label className="shift-split"><input type="checkbox" checked={split} onChange={(event) => setSplit(event.currentTarget.checked)} /> {copy.split}</label>
        {split ? (
          <div className="shift-hours">
            {time("secondStarts", copy.secondStarts, saved?.secondStarts)}
            {time("secondEnds", copy.secondEnds, saved?.secondEnds)}
          </div>
        ) : null}
        {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
        <ModalActions>
          <button className="btn primary" type="submit" aria-busy={pending || undefined}><SaveIcon />{pending ? copy.saving : copy.save}</button>
          {saved ? <button className="btn secondary" type="button" onClick={() => send(null, copy.removed)}><TrashIcon />{copy.remove}</button> : null}
          <button className="btn secondary" type="button" onClick={onCancel}><CancelIcon />{copy.cancel}</button>
        </ModalActions>
      </fieldset>
    </form>
  );
}
