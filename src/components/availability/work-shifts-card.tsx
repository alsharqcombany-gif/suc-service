"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill } from "@/components/fleet/format";
import { FormSection, LocalizedNameFields } from "@/components/fleet/form-layout";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClockIcon, EditIcon, PlusIcon, SaveIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { Card } from "@/components/layout/card";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { RecordGrid, RecordTile } from "@/components/layout/record-tile";
import { removeWorkShift, saveWorkShift } from "@/features/availability/actions";
import { SHIFT_NAME_MAX, shiftHours, type ShiftError, type WorkShift } from "@/features/availability/model";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Weekday names, Sunday first (2026-12-20 is a Sunday). */
function dayNames(locale: Locale): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
  return DAYS.map((day) => format.format(new Date(Date.UTC(2026, 11, 20 + day))));
}

/**
 * Admin Settings → "Shift schedules" (user request 2026-12-20): the shifts every employee picks from in
 * their own profile. The picked shift alone decides when a person is Working. Server actions authorize
 * `branches:manage`. Same layout as "Fault categories".
 */
export function WorkShiftsCard({ locale, messages, shifts }: Readonly<{ locale: Locale; messages: Messages; shifts: WorkShift[] | null }>) {
  const tx = useContentText();
  const copy = messages.operations.shifts;
  const router = useRouter();
  const names = dayNames(locale);
  const [editing, setEditing] = useState<WorkShift | "new" | null>(null);
  const [error, setError] = useState<ShiftError | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const current = editing === "new" ? null : editing;

  function open(next: WorkShift | "new") {
    setError(null);
    setEditing(next);
  }

  function perform(action: () => Promise<{ ok: true } | { ok: false; error: ShiftError }>) {
    setError(null);
    startTransition(async () => {
      const result = await action().catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(result.error);
      setEditing(null);
      router.refresh();
    });
  }

  async function remove(shift: WorkShift) {
    if (!(await confirm({ title: copy.delete, message: fill(copy.confirmDelete, { name: tx(shift.names[locale]) }), confirmLabel: copy.delete, cancelLabel: copy.cancel }))) return;
    perform(() => removeWorkShift(shift.id));
  }

  return (
    <Card kind="content" className="evaluation-cards" lead={<span className="icon-tile lg" aria-hidden="true"><ClockIcon /></span>} titleId="work-shifts-title" aria-labelledby="work-shifts-title" title={copy.title} description={copy.description}
      actions={shifts !== null ? <button className="btn primary" type="button" onClick={() => open("new")} disabled={pending}><PlusIcon />{copy.add}</button> : null}>
      <div className="evaluation-cards-body">
        {error && !editing ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
        {shifts === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : shifts.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : (
          <RecordGrid label={copy.title}>
            {shifts.map((shift) => (
              <RecordTile
                key={shift.id}
                icon={<ClockIcon />}
                title={tx(shift.names[locale])}
                meta={[
                  { key: "days", icon: MetaIcons.period, text: shift.schedule.days.length === DAYS.length ? copy.everyDay : shift.schedule.days.map((day) => names[day]).join(" · ") },
                  { key: "hours", icon: MetaIcons.time, text: <bdi dir="ltr">{shiftHours(shift.schedule)}</bdi> },
                ]}
                actions={<>
                  <button className="btn sm secondary" type="button" onClick={() => open(shift)} disabled={pending}><EditIcon />{copy.edit}</button>
                  <button className="btn sm danger" type="button" onClick={() => void remove(shift)} disabled={pending}><TrashIcon />{copy.delete}</button>
                </>}
              />
            ))}
          </RecordGrid>
        )}
        <p className="evaluation-cards-note">{copy.note}</p>
      </div>
      <FleetModal open={editing !== null} onClose={() => setEditing(null)} titleId="work-shift-form-title" wide busy={pending} className="evaluation-card-dialog"
        title={current ? fill(copy.editTitle, { name: tx(current.names[locale]) }) : copy.newTitle} icon={current ? <EditIcon /> : <ClockIcon />}>
        {editing ? (
          <ShiftForm key={current?.id ?? "new"} shift={current} dayNames={names} locale={locale} messages={messages} pending={pending} error={error}
            onCancel={() => setEditing(null)} onSubmit={(shiftNames, schedule) => perform(() => saveWorkShift(current?.id ?? null, shiftNames, schedule))} />
        ) : null}
      </FleetModal>
      {confirmNode}
    </Card>
  );
}

function ShiftForm({ shift, dayNames: days, locale, messages, pending, error, onCancel, onSubmit }: Readonly<{
  shift: WorkShift | null;
  dayNames: readonly string[];
  locale: Locale;
  messages: Messages;
  pending: boolean;
  error: ShiftError | null;
  onCancel: () => void;
  onSubmit: (names: unknown, schedule: unknown) => void;
}>) {
  const copy = messages.operations.shifts;
  const saved = shift?.schedule;
  const [split, setSplit] = useState(Boolean(saved?.secondStarts));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSubmit(
      Object.fromEntries(locales.map((code) => [code, form.get(`name-${code}`)])),
      { days: form.getAll("days").map(Number), starts: form.get("starts"), ends: form.get("ends"), secondStarts: form.get("secondStarts"), secondEnds: form.get("secondEnds") },
    );
  }

  const time = (name: string, label: string, value: string | null | undefined) => (
    <label className="field">
      <span className="field-label">{label} <span className="required">*</span></span>
      <input className="input" type="time" name={name} required defaultValue={value ?? ""} aria-invalid={error === "invalidHours" || undefined} />
    </label>
  );

  return (
    <form className="evaluation-card-form" onSubmit={submit} aria-labelledby="work-shift-form-title" aria-busy={pending || undefined}>
      <LocalizedNameFields copy={messages.translation} title={copy.names} labels={messages.excellence.cards.nameIn} values={shift?.names} maxLength={SHIFT_NAME_MAX} focusLocale={locale} disabled={pending} />
      <FormSection title={copy.schedule} hint={copy.endsHint} id="work-shift-hours" disabled={pending}>
        <div className="field">
          <span className="field-label" id="shift-days-label">{copy.days} <span className="required">*</span></span>
          <div className="shift-days" role="group" aria-labelledby="shift-days-label">
            {DAYS.map((day) => <label key={day}><input type="checkbox" name="days" value={day} defaultChecked={saved?.days.includes(day)} /> {days[day]}</label>)}
          </div>
        </div>
        <div className="shift-hours">
          {time("starts", copy.starts, saved?.starts)}
          {time("ends", copy.ends, saved?.ends)}
        </div>
        <label className="shift-split"><input type="checkbox" checked={split} onChange={(event) => setSplit(event.currentTarget.checked)} /> {copy.split}</label>
        {split ? (
          <div className="shift-hours">
            {time("secondStarts", copy.secondStarts, saved?.secondStarts)}
            {time("secondEnds", copy.secondEnds, saved?.secondEnds)}
          </div>
        ) : null}
      </FormSection>
      {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
      <ModalActions>
        <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.saving : copy.save}</button>
        <button className="btn secondary" type="button" onClick={onCancel} disabled={pending}><CancelIcon />{copy.cancel}</button>
      </ModalActions>
    </form>
  );
}
