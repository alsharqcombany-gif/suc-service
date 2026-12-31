"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "@/components/offline/router";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, EditIcon, EyeIcon, EyeOffIcon, PlusIcon, SaveIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { addTaskType, removeTaskType, renameAddedTaskType, saveEvaluationCard, setTaskTypeVisibility } from "@/features/excellence/actions";
import { ALLOTTED_MINUTES_MAX, TASK_EVALUATION_CHOICES, type RatingError, type TaskTypeCard, type TaskTypeImageError } from "@/features/excellence/model";
import type { BranchChoice } from "@/features/work/server";
import { MAX_PHOTOS, READINGS, TASK_TYPE_NAME_MAX, taskTypeName, type PhotoMinimums, type ReadingRule, type TaskType } from "@/features/work/model";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { RecordGrid, RecordTile, SectionToolbar } from "@/components/layout/record-tile";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import { saveTaskTypeImage, TaskTypeImageField, type TaskTypeImageChange } from "@/components/excellence/task-type-image-field";
import { FormSection, InputWithUnit, LocalizedNameFields } from "@/components/fleet/form-layout";
import { DEFAULT_FAULT_ACTION, FAULT_ACTIONS } from "@/features/faults/model";
import { ReadingRuleFields, readingRuleOf } from "@/components/excellence/reading-rule-fields";
import { useContentText } from "@/components/i18n/content-text";


type Editing = { mode: "new" } | { mode: "edit"; key: TaskType };
type Result = { ok: true } | { ok: false; error: RatingError | TaskTypeImageError };

/**
 * Admin Settings → "Task and evaluation management" › Task types tab (2026-12-19; was its own card): every task
 * type Workers can choose, built-in or added by the Admin, with its 1–5
 * rating, photo minimums, allotted time and branch. The Admin adds types
 * (names in the four languages, a rating, "before"/"after" photo minimums,
 * 0 = optional, an optional allotted time in minutes, and all branches or one
 * branch), edits added types (names, photos), the rating, time and branch of
 * any type, hides or shows any type, and deletes an added type that no task
 * uses. Any type can ask for vehicle readings (odometer, fuel, oil, and others the Admin names) before, after or both (2026-12-27). Any type can have an image, shown beside it wherever it is chosen (2026-12-21). Each type also says what a
 * fault report does to its tasks: transfer them to maintenance or let them continue (2026-12-22). Server actions authorize `evaluations:manage`.
 */
export function TaskTypesSection({ locale, messages, types, branches }: Readonly<{ locale: Locale; messages: Messages; types: TaskTypeCard[] | null; branches: BranchChoice[] | null }>) {
  const tx = useContentText();
  const copy = messages.excellence.cards;
  const faults = messages.faults;
  const router = useRouter();
  const format = formatters(locale);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [image, setImage] = useState<TaskTypeImageChange>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const cards = types ?? [];
  const nameOf = (card: TaskTypeCard) => tx(taskTypeName(card.key, card.names, locale, messages.monitor.taskTypes));
  const current = editing?.mode === "edit" ? cards.find((card) => card.key === editing.key) : undefined;
  const askNames = editing?.mode === "new" || (current !== undefined && !current.builtin);
  const photoSummary = (min: PhotoMinimums) => min.before === 0 && min.after === 0
    ? copy.photosNone
    : fill(copy.photosSummary, { before: format.number(min.before), after: format.number(min.after) });
  const readingsSummary = (rule: ReadingRule) => [
    ...READINGS.flatMap((reading) => rule[reading] ? [{ name: copy.readingNames[reading], timing: rule[reading] }] : []),
    ...(rule.custom ?? []).map(({ name, timing }) => ({ name: tx(name), timing })),
  ].map(({ name, timing }) => `${name} (${copy.readingTimings[timing]})`).join(" · ");
  const branchName = (id: string | null) => id === null ? copy.allBranches : tx((branches ?? []).find((branch) => branch.id === id)?.name) ?? copy.unknownBranch;
  // A type limited to a branch missing from the list (list failed to load) keeps its value as a choice.
  const branchOptions = (selected: string | null) => {
    const list = branches ?? [];
    return selected !== null && !list.some((branch) => branch.id === selected) ? [...list, { id: selected, name: copy.unknownBranch }] : list;
  };

  function open(next: Editing) {
    setError(null);
    setImage(undefined);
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
    const names = Object.fromEntries(locales.map((code) => [code, form.get(`name-${code}`)]));
    const photos = { before: form.get("photos-before"), after: form.get("photos-after") };
    // «بتقييم» / «بدون تقييم» (user request 2026-12-19): whether the type's tasks count in evaluations.
    const evaluated = form.get("evaluated");
    // What a fault report does to the type's tasks (2026-12-22).
    const settings = { allottedMinutes: form.get("allotted-minutes"), branchId: form.get("branch"), faultAction: form.get("fault-action"), readings: readingRuleOf(form) };
    if (editing.mode === "new") {
      perform(async () => {
        const added = await addTaskType(names, evaluated, photos, settings);
        if (!added.ok || !image) return added;
        const saved = await saveTaskTypeImage(added.key, image);
        if (!saved.ok) {
          // The type exists now: go on as an edit, so saving again retries the image and never adds a second type.
          setEditing({ mode: "edit", key: added.key });
          router.refresh();
        }
        return saved;
      }, () => setEditing(null));
      return;
    }
    const key = editing.key;
    perform(async () => {
      if (askNames) {
        const renamed = await renameAddedTaskType(key, names, photos);
        if (!renamed.ok) return renamed;
      }
      const saved = await saveEvaluationCard(key, evaluated, settings);
      return saved.ok && image !== undefined ? saveTaskTypeImage(key, image) : saved;
    }, () => setEditing(null));
  }

  async function toggleHidden(card: TaskTypeCard) {
    if (!card.hidden && !(await confirm({ title: copy.hide, message: fill(copy.confirmHide, { type: nameOf(card) }), confirmLabel: copy.hide, cancelLabel: copy.cancel, icon: <EyeOffIcon /> }))) return;
    perform(() => setTaskTypeVisibility(card.key, !card.hidden));
  }

  async function remove(card: TaskTypeCard) {
    if (!(await confirm({ title: copy.delete, message: fill(copy.confirmDelete, { type: nameOf(card) }), confirmLabel: copy.delete, cancelLabel: copy.cancel }))) return;
    perform(() => removeTaskType(card.key), () => {
      if (editing?.mode === "edit" && editing.key === card.key) setEditing(null);
    });
  }

  return (
    <>
      <SectionToolbar description={copy.description} action={types !== null ? (
        <button className="btn primary" type="button" onClick={() => open({ mode: "new" })} disabled={pending}><PlusIcon />{copy.add}</button>
      ) : null} />
      {error && !editing ? <p className="notice tone-danger" role="alert">{error}</p> : null}
      {types === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}
      {types !== null && cards.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : null}
      {cards.length > 0 ? (
        <RecordGrid label={copy.title}>
          {cards.map((card) => (
            <RecordTile
              key={card.key}
              icon={<TaskTypeIcon type={card.key} imageUrl={card.imageUrl} />}
              title={nameOf(card)}
              muted={card.hidden}
              badges={<>
                {card.builtin ? null : <span className="status sm tone-neutral no-dot">{copy.added}</span>}
                {card.hidden ? <span className="status sm tone-warning no-dot">{copy.hidden}</span> : null}
              </>}
              meta={[
                { key: "photos", icon: MetaIcons.photos, text: photoSummary(card.minPhotos) },
                ...(readingsSummary(card.readings) ? [{ key: "readings", icon: MetaIcons.readings, text: readingsSummary(card.readings) }] : []),
                { key: "time", icon: MetaIcons.time, text: card.allottedMinutes !== null ? fill(copy.allottedSummary, { minutes: format.number(card.allottedMinutes) }) : copy.allottedNone },
                { key: "branch", icon: MetaIcons.branch, text: branchName(card.branchId) },
                { key: "rating", icon: MetaIcons.rating, text: card.evaluated ? copy.rated : copy.noRating },
                { key: "fault", icon: MetaIcons.method, text: fill(faults.taskType.summary, { action: faults.actions[card.faultAction] }) },
              ]}
              actions={<>
                <button className="btn sm secondary" type="button" onClick={() => open({ mode: "edit", key: card.key })} disabled={pending}><EditIcon />{copy.edit}</button>
                <button className="btn sm secondary" type="button" onClick={() => void toggleHidden(card)} disabled={pending}>{card.hidden ? <><EyeIcon />{copy.show}</> : <><EyeOffIcon />{copy.hide}</>}</button>
                {!card.builtin ? <button className="btn sm danger" type="button" onClick={() => void remove(card)} disabled={pending}><TrashIcon />{copy.delete}</button> : null}
              </>}
            />
          ))}
        </RecordGrid>
      ) : null}
      <p className="evaluation-cards-note">{copy.note}</p><FleetModal
        open={editing !== null}
        onClose={() => setEditing(null)}
        titleId="evaluation-card-form-title"
        title={current ? fill(copy.editTitle, { type: nameOf(current) }) : copy.newTitle}
        description={editing?.mode === "new" ? copy.newHint : undefined}
        wide
        busy={pending}
        icon={current ? <EditIcon /> : <ClipboardIcon />}
        className="evaluation-card-dialog"
      >
        {editing && (editing.mode === "new" || current) ? (
          <form key={editing.mode === "edit" ? editing.key : "new"} className="evaluation-card-form" onSubmit={submit} aria-labelledby="evaluation-card-form-title">
            <TaskTypeImageField messages={messages} type={current?.key ?? ""} imageUrl={current?.imageUrl ?? null} disabled={pending} onChange={setImage} />
            {askNames ? (
              <>
                <LocalizedNameFields copy={messages.translation} title={copy.names} labels={copy.nameIn} values={current?.names} maxLength={TASK_TYPE_NAME_MAX} focusLocale={locale} disabled={pending} />
                <FormSection title={copy.photos} hint={copy.photosHint} columns={2} id="evaluation-photos" disabled={pending}>
                  {(["before", "after"] as const).map((side) => (
                    <label key={side} className="field">
                      <span className="field-label">{side === "before" ? copy.photosBefore : copy.photosAfter}</span>
                      <input
                        className="input"
                        name={`photos-${side}`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={MAX_PHOTOS}
                        step={1}
                        required
                        defaultValue={current?.minPhotos[side] ?? 0}
                      />
                    </label>
                  ))}
                </FormSection>
              </>
            ) : current?.builtin ? (
              <p className="evaluation-card-hint">{photoSummary(current.minPhotos)} · {copy.photosBuiltinNote}</p>
            ) : null}
            <ReadingRuleFields messages={messages} type={current?.key ?? ""} rule={current?.readings} disabled={pending} />
            <FormSection title={copy.settingsTitle} columns={2} disabled={pending}>
              <label className="field">
                <span className="field-label">{copy.rating}</span>
                <select
                  className="select"
                  name="evaluated"
                  required
                  defaultValue={current ? (current.evaluated ? "rated" : "unrated") : ""}
                  aria-invalid={error === copy.errors.invalidRating || undefined}
                >
                  <option value="" disabled>{copy.ratingPlaceholder}</option>
                  {TASK_EVALUATION_CHOICES.map((choice) => <option key={choice} value={choice}>{choice === "rated" ? copy.rated : copy.noRating}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field-label">{copy.allotted}</span>
                <InputWithUnit unit={copy.minutesUnit}>
                  <input
                    className="input"
                    name="allotted-minutes"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={ALLOTTED_MINUTES_MAX}
                    step={1}
                    placeholder={copy.allottedNone}
                    defaultValue={current?.allottedMinutes ?? ""}
                    aria-describedby="evaluation-allotted-hint"
                    aria-invalid={error === copy.errors.invalidTime || undefined}
                  />
                </InputWithUnit>
                <small id="evaluation-allotted-hint" className="field-hint">{copy.allottedHint}</small>
              </label>
              <label className="field">
                <span className="field-label">{copy.branch}</span>
                <select
                  className="select"
                  name="branch"
                  defaultValue={current?.branchId ?? ""}
                  aria-describedby="evaluation-branch-hint"
                  aria-invalid={error === copy.errors.invalidBranch || undefined}
                >
                  <option value="">{copy.allBranches}</option>
                  {branchOptions(current?.branchId ?? null).map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                </select>
                <small id="evaluation-branch-hint" className="field-hint">{branches === null ? copy.branchesLoadError : copy.branchHint}</small>
              </label>
              <label className="field">
                <span className="field-label">{faults.taskType.label}</span>
                <select
                  className="select"
                  name="fault-action"
                  required
                  defaultValue={current?.faultAction ?? DEFAULT_FAULT_ACTION}
                  aria-describedby="evaluation-fault-hint"
                  aria-invalid={error === copy.errors.invalidFaultAction || undefined}
                >
                  {FAULT_ACTIONS.map((action) => <option key={action} value={action}>{faults.actions[action]}</option>)}
                </select>
                <small id="evaluation-fault-hint" className="field-hint">{faults.taskType.hint}</small>
              </label>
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
