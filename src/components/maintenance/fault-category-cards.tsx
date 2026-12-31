"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, EditIcon, EyeIcon, EyeOffIcon, PlusIcon, SaveIcon, TrashIcon, WrenchIcon } from "@/components/fleet/modal-icons";
import { addFaultCategory, removeFaultCategory, saveFaultCategory, setFaultCategoryVisibility } from "@/features/maintenance/fault-types-actions";
import { FAULT_DAYS_MAX, FAULT_DAYS_MIN, FAULT_HOURS_MAX, FAULT_HOURS_MIN, FAULT_TYPE_NAME_MAX, faultTypeLabel, type DurationUnit, type FaultCategory, type FaultType, type FaultTypeError } from "@/features/maintenance/fault-types";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { FormSection, LocalizedNameFields } from "@/components/fleet/form-layout";
import { RecordGrid, RecordTile, SectionToolbar } from "@/components/layout/record-tile";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { useContentText } from "@/components/i18n/content-text";


type Editing = { mode: "new" } | { mode: "edit"; key: FaultType };
type Result = { ok: true } | { ok: false; error: FaultTypeError };

/**
 * A tab of "Fault management" (`FaultManagementAdmin`). Admin Settings → "Fault categories" (تصنيفات الأعطال, user decisions
 * 2026-12-13): every fault category of maintenance cards, built-in or added,
 * with its range of days, its default, and whether the Maintenance Supervisor
 * picks the days. The Admin adds categories (names in the four languages),
 * edits any category's days (and an added one's names), hides or shows any,
 * and deletes an added category no card uses. Server actions authorize
 * `fault-types:manage`. Same layout as "Tasks and Evaluations".
 */
export function FaultCategoriesSection({ locale, messages, categories }: Readonly<{ locale: Locale; messages: Messages; categories: FaultCategory[] | null }>) {
  const tx = useContentText();
  const copy = messages.fleet.faultCategories;
  const nameIn = messages.excellence.cards.nameIn;
  const router = useRouter();
  const format = formatters(locale);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Unit of the minimum in the open form (2026-12-17): days, or hours.
  const [minUnit, setMinUnit] = useState<DurationUnit>("days");
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const list = categories ?? [];
  const nameOf = (category: FaultCategory) => tx(faultTypeLabel(category.key, category.names, locale, messages.fleet.faultTypes));
  const current = editing?.mode === "edit" ? list.find((category) => category.key === editing.key) : undefined;
  const askNames = editing?.mode === "new" || (current !== undefined && !current.builtin);

  function open(next: Editing) {
    setError(null);
    const target = next.mode === "edit" ? list.find((category) => category.key === next.key) : undefined;
    setMinUnit(target?.minHours != null ? "hours" : "days");
    setEditing(next);
  }

  function perform(action: () => Promise<Result>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action().catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setError(copy.errors[result.error]);
        return;
      }
      after?.();
      router.refresh();
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const names = askNames ? Object.fromEntries(locales.map((code) => [code, form.get(`name-${code}`)])) : null;
    const days = { minDays: form.get("min-days"), minUnit, maxDays: form.get("max-days"), defaultDays: form.get("default-days"), supervisorChooses: form.get("supervisor-chooses") === "on" };
    if (editing.mode === "new") {
      perform(() => addFaultCategory(names, days), () => setEditing(null));
      return;
    }
    const key = editing.key;
    perform(() => saveFaultCategory(key, days, names), () => setEditing(null));
  }

  async function toggleHidden(category: FaultCategory) {
    if (!category.hidden && !(await confirm({ title: copy.hide, message: fill(copy.confirmHide, { type: nameOf(category) }), confirmLabel: copy.hide, cancelLabel: copy.cancel, icon: <EyeOffIcon /> }))) return;
    perform(() => setFaultCategoryVisibility(category.key, !category.hidden));
  }

  async function remove(category: FaultCategory) {
    if (!(await confirm({ title: copy.delete, message: fill(copy.confirmDelete, { type: nameOf(category) }), confirmLabel: copy.delete, cancelLabel: copy.cancel }))) return;
    perform(() => removeFaultCategory(category.key), () => {
      if (editing?.mode === "edit" && editing.key === category.key) setEditing(null);
    });
  }

  return (
    <>
        <SectionToolbar description={copy.description} action={categories !== null ? (
          <button className="btn primary" type="button" onClick={() => open({ mode: "new" })} disabled={pending}><PlusIcon />{copy.add}</button>
        ) : null} />
        {error && !editing ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        {categories === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}
        {categories !== null && list.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : null}

        {list.length > 0 ? (
          <RecordGrid label={copy.title}>
            {list.map((category) => (
              <RecordTile
                key={category.key}
                icon={<WrenchIcon />}
                title={nameOf(category)}
                muted={category.hidden}
                badges={<>
                  {category.builtin ? null : <span className="status sm tone-neutral no-dot">{copy.added}</span>}
                  {category.hidden ? <span className="status sm tone-warning no-dot">{copy.hidden}</span> : null}
                </>}
                meta={[
                  { key: "days", icon: MetaIcons.time, text: fill(category.minHours !== null ? copy.daysRangeHours : copy.daysRange, { min: format.number(category.minHours ?? category.minDays), max: format.number(category.maxDays) }) },
                  { key: "default", icon: MetaIcons.period, text: fill(copy.defaultSummary, { default: format.number(category.defaultDays) }) },
                  { key: "who", icon: MetaIcons.method, text: category.supervisorChooses ? copy.supervisorChooses : copy.adminSets },
                ]}
                actions={<>
                  <button className="btn sm secondary" type="button" onClick={() => open({ mode: "edit", key: category.key })} disabled={pending}><EditIcon />{copy.edit}</button>
                  <button className="btn sm secondary" type="button" onClick={() => void toggleHidden(category)} disabled={pending}>{category.hidden ? <><EyeIcon />{copy.show}</> : <><EyeOffIcon />{copy.hide}</>}</button>
                  {!category.builtin ? <button className="btn sm danger" type="button" onClick={() => void remove(category)} disabled={pending}><TrashIcon />{copy.delete}</button> : null}
                </>}
              />
            ))}
          </RecordGrid>
        ) : null}

        <p className="evaluation-cards-note">{copy.note}</p>
      <FleetModal
        open={editing !== null}
        onClose={() => setEditing(null)}
        titleId="fault-category-form-title"
        title={current ? fill(copy.editTitle, { type: nameOf(current) }) : copy.newTitle}
        description={editing?.mode === "new" ? copy.newHint : undefined}
        wide
        busy={pending}
        icon={current ? <EditIcon /> : <WrenchIcon />}
        className="evaluation-card-dialog"
      >
        {editing && (editing.mode === "new" || current) ? (
          <form key={editing.mode === "edit" ? editing.key : "new"} className="evaluation-card-form" onSubmit={submit} aria-labelledby="fault-category-form-title">
            {askNames ? (
              <LocalizedNameFields copy={messages.translation} title={copy.names} labels={nameIn} values={current?.names} maxLength={FAULT_TYPE_NAME_MAX} focusLocale={locale} disabled={pending} />
            ) : null}
            <FormSection title={copy.durationsTitle} hint={copy.daysHint} id="fault-days" columns={3} disabled={pending}>
              <div className="field">
                <label className="field-label" htmlFor="fault-min-value">{copy.minDays}</label>
                <span className="fault-min-duration">
                  <input
                    id="fault-min-value"
                    className="input"
                    name="min-days"
                    type="number"
                    inputMode="numeric"
                    min={minUnit === "hours" ? FAULT_HOURS_MIN : FAULT_DAYS_MIN}
                    max={minUnit === "hours" ? FAULT_HOURS_MAX : FAULT_DAYS_MAX}
                    step={1}
                    required
                    defaultValue={current?.minHours ?? current?.minDays ?? 1}
                    aria-invalid={error === copy.errors.invalidDays || undefined}
                  />
                  <select className="select" value={minUnit} onChange={(event) => setMinUnit(event.currentTarget.value as DurationUnit)} aria-label={copy.minUnit}>
                    <option value="days">{copy.unitDays}</option>
                    <option value="hours">{copy.unitHours}</option>
                  </select>
                </span>
              </div>
              {([["max-days", copy.maxDays, current?.maxDays ?? 30], ["default-days", copy.defaultDays, current?.defaultDays ?? 7]] as const).map(([name, label, value]) => (
                <label key={name} className="field">
                  <span className="field-label">{label}</span>
                  <input
                    className="input"
                    name={name}
                    type="number"
                    inputMode="numeric"
                    min={FAULT_DAYS_MIN}
                    max={FAULT_DAYS_MAX}
                    step={1}
                    required
                    defaultValue={value}
                    aria-invalid={error === copy.errors.invalidDays || undefined}
                  />
                </label>
              ))}
            </FormSection>
            <label className="fault-choose-toggle">
              <input type="checkbox" name="supervisor-chooses" defaultChecked={current?.supervisorChooses ?? true} disabled={pending} aria-describedby="fault-choose-hint" />
              <span>
                <strong>{copy.choose}</strong>
                <small id="fault-choose-hint">{copy.chooseHint}</small>
              </span>
            </label>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.saving : copy.save}</button>
              <button className="btn secondary" type="button" onClick={() => setEditing(null)} disabled={pending}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>{confirmNode}
    </>
  );
}
