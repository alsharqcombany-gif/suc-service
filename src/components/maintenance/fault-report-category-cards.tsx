"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fill } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, EditIcon, EyeIcon, EyeOffIcon, PlusIcon, SaveIcon, TrashIcon, WarningIcon } from "@/components/fleet/modal-icons";
import { FormSection, LocalizedNameFields } from "@/components/fleet/form-layout";
import { RecordGrid, RecordTile, SectionToolbar } from "@/components/layout/record-tile";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { addFaultReportCategory, removeFaultReportCategory, saveFaultReportCategory, setFaultReportCategoryVisibility } from "@/features/faults/actions";
import { FAULT_CATEGORY_NAME_MAX, FAULT_LEVELS, faultCategoryName, type FaultError, type FaultReportCategory } from "@/features/faults/model";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

type Editing = { mode: "new" } | { mode: "edit"; id: string };
type Result = { ok: true } | { ok: false; error: FaultError };

/**
 * A tab of "Fault management" (`FaultManagementAdmin`). Admin Settings → «فئات بلاغات الأعطال» (user decision 2026-12-22): the categories a Worker picks under
 * "Fault detected", separate from the maintenance-card fault categories. Each has names in the four languages
 * and a level that sets the Supervisor's alert (critical: repeating until acknowledged; normal: one
 * notification). The Admin adds, edits, hides or shows any category, and deletes one no report uses. Server
 * actions authorize `fault-types:manage`. Same layout as "Fault categories".
 */
export function FaultReportCategoriesSection({ locale, messages, categories }: Readonly<{ locale: Locale; messages: Messages; categories: FaultReportCategory[] | null }>) {
  const tx = useContentText();
  const copy = messages.faults.admin;
  const errors = messages.faults.errors;
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const list = categories ?? [];
  const current = editing?.mode === "edit" ? list.find((category) => category.id === editing.id) : undefined;
  const nameOf = (category: FaultReportCategory) => tx(faultCategoryName(category.names, locale));

  function open(next: Editing) {
    setError(null);
    setEditing(next);
  }

  function perform(action: () => Promise<Result>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action().catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setError(errors[result.error]);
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
    const names = Object.fromEntries(locales.map((code) => [code, form.get(`name-${code}`)]));
    const level = form.get("level");
    if (editing.mode === "new") {
      perform(() => addFaultReportCategory(names, level), () => setEditing(null));
      return;
    }
    const id = editing.id;
    perform(() => saveFaultReportCategory(id, names, level), () => setEditing(null));
  }

  async function toggleHidden(category: FaultReportCategory) {
    if (!category.hidden && !(await confirm({ title: copy.hide, message: fill(copy.confirmHide, { name: nameOf(category) }), confirmLabel: copy.hide, cancelLabel: copy.cancel, icon: <EyeOffIcon /> }))) return;
    perform(() => setFaultReportCategoryVisibility(category.id, !category.hidden));
  }

  async function remove(category: FaultReportCategory) {
    if (!(await confirm({ title: copy.delete, message: fill(copy.confirmDelete, { name: nameOf(category) }), confirmLabel: copy.delete, cancelLabel: copy.cancel }))) return;
    perform(() => removeFaultReportCategory(category.id), () => {
      if (editing?.mode === "edit" && editing.id === category.id) setEditing(null);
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
                key={category.id}
                icon={<WarningIcon />}
                title={nameOf(category)}
                muted={category.hidden}
                badges={<>
                  <span className={`status sm no-dot ${category.level === "critical" ? "tone-danger" : "tone-neutral"}`}>{messages.faults.levels[category.level]}</span>
                  {category.hidden ? <span className="status sm tone-warning no-dot">{copy.hidden}</span> : null}
                </>}
                meta={[{ key: "level", icon: MetaIcons.method, text: copy.levelHints[category.level] }]}
                actions={<>
                  <button className="btn sm secondary" type="button" onClick={() => open({ mode: "edit", id: category.id })} disabled={pending}><EditIcon />{copy.edit}</button>
                  <button className="btn sm secondary" type="button" onClick={() => void toggleHidden(category)} disabled={pending}>{category.hidden ? <><EyeIcon />{copy.show}</> : <><EyeOffIcon />{copy.hide}</>}</button>
                  <button className="btn sm danger" type="button" onClick={() => void remove(category)} disabled={pending}><TrashIcon />{copy.delete}</button>
                </>}
              />
            ))}
          </RecordGrid>
        ) : null}
        <p className="evaluation-cards-note">{copy.note}</p>
      <FleetModal
        open={editing !== null}
        onClose={() => setEditing(null)}
        titleId="fault-report-category-form-title"
        title={current ? fill(copy.editTitle, { name: nameOf(current) }) : copy.newTitle}
        wide
        busy={pending}
        icon={current ? <EditIcon /> : <WarningIcon />}
        className="evaluation-card-dialog"
      >
        {editing && (editing.mode === "new" || current) ? (
          <form key={editing.mode === "edit" ? editing.id : "new"} className="evaluation-card-form" onSubmit={submit} aria-labelledby="fault-report-category-form-title">
            <LocalizedNameFields copy={messages.translation} title={copy.names} labels={messages.excellence.cards.nameIn} values={current?.names} maxLength={FAULT_CATEGORY_NAME_MAX} focusLocale={locale} disabled={pending} />
            <FormSection title={copy.level} columns={2} disabled={pending}>
              {FAULT_LEVELS.map((level) => (
                <label key={level} className="fault-choose-toggle">
                  <input type="radio" name="level" value={level} required defaultChecked={(current?.level ?? "normal") === level} />
                  <span>
                    <strong>{messages.faults.levels[level]}</strong>
                    <small>{copy.levelHints[level]}</small>
                  </span>
                </label>
              ))}
            </FormSection>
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
