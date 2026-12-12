"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, EditIcon, EyeOffIcon, SaveIcon } from "@/components/fleet/modal-icons";
import { addTaskType, removeTaskType, renameAddedTaskType, saveEvaluationCard, setTaskTypeVisibility } from "@/features/excellence/actions";
import { ALLOTTED_MINUTES_MAX, RATING_MAX, RATING_MIN, type RatingError, type TaskTypeCard } from "@/features/excellence/model";
import type { BranchChoice } from "@/features/work/server";
import { MAX_PHOTOS, TASK_TYPE_NAME_MAX, taskTypeName, type PhotoMinimums, type TaskType } from "@/features/work/model";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const RATING_VALUES = Array.from({ length: RATING_MAX - RATING_MIN + 1 }, (_, index) => RATING_MIN + index);
/** Option value meaning "no rating" (built-in types only). */
const NO_RATING = "none";
const RTL_LOCALES: readonly Locale[] = ["ar", "ur"];

type Editing = { mode: "new" } | { mode: "edit"; key: TaskType };
type Result = { ok: true } | { ok: false; error: RatingError };

/**
 * Admin profile → "Tasks and Evaluations" (المهام والتقييمات): every task
 * type Workers can choose, built-in or added by the Admin, with its 1–5
 * rating, photo minimums, allotted time and branch. The Admin adds types
 * (names in the four languages, a rating, "before"/"after" photo minimums,
 * 0 = optional, an optional allotted time in minutes, and all branches or one
 * branch), edits added types (names, photos), the rating, time and branch of
 * any type, hides or shows any type, and deletes an added type that no task
 * uses. Server actions authorize `evaluations:manage`.
 */
export function EvaluationCards({ locale, messages, types, branches }: Readonly<{ locale: Locale; messages: Messages; types: TaskTypeCard[] | null; branches: BranchChoice[] | null }>) {
  const copy = messages.excellence.cards;
  const router = useRouter();
  const format = formatters(locale);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const cards = types ?? [];
  const nameOf = (card: TaskTypeCard) => taskTypeName(card.key, card.names, locale, messages.monitor.taskTypes);
  const current = editing?.mode === "edit" ? cards.find((card) => card.key === editing.key) : undefined;
  const askNames = editing?.mode === "new" || (current !== undefined && !current.builtin);
  const photoSummary = (min: PhotoMinimums) => min.before === 0 && min.after === 0
    ? copy.photosNone
    : fill(copy.photosSummary, { before: format.number(min.before), after: format.number(min.after) });
  const branchName = (id: string | null) => id === null ? copy.allBranches : (branches ?? []).find((branch) => branch.id === id)?.name ?? copy.unknownBranch;
  // A type limited to a branch missing from the list (list failed to load) keeps its value as a choice.
  const branchOptions = (selected: string | null) => {
    const list = branches ?? [];
    return selected !== null && !list.some((branch) => branch.id === selected) ? [...list, { id: selected, name: copy.unknownBranch }] : list;
  };

  function open(next: Editing) {
    setError(null);
    setEditing(next);
  }

  function perform(action: () => Promise<Result>, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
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
    const rawRating = form.get("rating");
    const rating = rawRating === NO_RATING ? null : rawRating;
    const settings = { allottedMinutes: form.get("allotted-minutes"), branchId: form.get("branch") };
    if (editing.mode === "new") {
      perform(() => addTaskType(names, rating, photos, settings), () => setEditing(null));
      return;
    }
    const key = editing.key;
    perform(async () => {
      if (askNames) {
        const renamed = await renameAddedTaskType(key, names, photos);
        if (!renamed.ok) return renamed;
      }
      return saveEvaluationCard(key, rating, settings);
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
    <section className="panel evaluation-cards" aria-labelledby="evaluation-cards-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="evaluation-cards-title">{copy.title}</h2>
          <p>{copy.description}</p>
        </div>
        {types !== null && editing === null ? (
          <button className="btn primary" type="button" onClick={() => open({ mode: "new" })} disabled={pending}>
            <span aria-hidden="true">＋</span> {copy.add}
          </button>
        ) : null}
      </header>

      <div className="evaluation-cards-body">
        {error && !editing ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        {types === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}

        {types !== null && cards.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : null}

        {cards.length > 0 ? (
          <ul className="evaluation-card-list">
            {cards.map((card) => (
              <li key={card.key} className={`evaluation-card${card.hidden ? " is-hidden" : ""}`}>
                <div className="evaluation-card-head">
                  <strong>{nameOf(card)}</strong>
                  {card.rating !== null
                    ? <span className="status sm tone-brand no-dot">{fill(copy.ratingOption, { value: format.number(card.rating) })}</span>
                    : <span className="status sm tone-neutral no-dot">{copy.noRating}</span>}
                </div>
                <span className="evaluation-card-meter" aria-hidden="true">
                  {RATING_VALUES.map((value) => <i key={value} className={card.rating !== null && value <= card.rating ? "is-on" : undefined} />)}
                </span>
                <small className="evaluation-card-photos">{photoSummary(card.minPhotos)}</small>
                <small className="evaluation-card-photos">
                  {card.allottedMinutes !== null ? fill(copy.allottedSummary, { minutes: format.number(card.allottedMinutes) }) : copy.allottedNone}
                  {" · "}
                  {branchName(card.branchId)}
                </small>
                <div className="evaluation-card-tags">
                  <span className="status sm tone-neutral no-dot">{card.builtin ? copy.builtin : copy.added}</span>
                  {card.hidden ? <span className="status sm tone-warning no-dot">{copy.hidden}</span> : null}
                </div>
                <small>{fill(copy.updated, { time: format.dateTime(card.updatedAt) })}</small>
                <div className="evaluation-card-actions">
                  <button className="btn sm" type="button" onClick={() => open({ mode: "edit", key: card.key })} disabled={pending}>{copy.edit}</button>
                  <button className="btn sm" type="button" onClick={() => void toggleHidden(card)} disabled={pending}>{card.hidden ? copy.show : copy.hide}</button>
                  {!card.builtin ? <button className="btn sm danger" type="button" onClick={() => void remove(card)} disabled={pending}>{copy.delete}</button> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <p className="evaluation-cards-note">{copy.note}</p>
      </div>

      <FleetModal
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
            {askNames ? (
              <div className="evaluation-form-grid">
                <fieldset className="field evaluation-names-field" disabled={pending}>
                  <legend className="field-label">{copy.names}</legend>
                  <div className="evaluation-names">
                    {locales.map((code) => (
                      <label key={code} className="field">
                        <span className="field-label">{copy.nameIn[code]}</span>
                        <input
                          className="input"
                          name={`name-${code}`}
                          required
                          minLength={2}
                          maxLength={TASK_TYPE_NAME_MAX}
                          lang={code}
                          dir={RTL_LOCALES.includes(code) ? "rtl" : "ltr"}
                          defaultValue={current?.names?.[code] ?? ""}
                          autoComplete="off"
                          autoFocus={code === locale}
                        />
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="field evaluation-photos-field" disabled={pending} aria-labelledby="evaluation-photos-title">
                  <strong id="evaluation-photos-title" className="field-label">{copy.photos}</strong>
                  <div className="evaluation-photos">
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
                  </div>
                  <p className="evaluation-card-hint">{copy.photosHint}</p>
                </fieldset>
              </div>
            ) : current?.builtin ? (
              <p className="evaluation-card-hint">{photoSummary(current.minPhotos)} · {copy.photosBuiltinNote}</p>
            ) : null}
            <fieldset className="evaluation-settings" disabled={pending}>
              <label className="field">
                <span className="field-label">{copy.rating}</span>
                <select
                  className="select"
                  name="rating"
                  required
                  defaultValue={current ? (current.rating === null ? (current.builtin ? NO_RATING : "") : String(current.rating)) : ""}
                  aria-invalid={error === copy.errors.invalidRating || undefined}
                >
                  <option value="" disabled>{copy.ratingPlaceholder}</option>
                  {[...RATING_VALUES].reverse().map((value) => (
                    <option key={value} value={value}>{fill(copy.ratingOption, { value: format.number(value) })}</option>
                  ))}
                  {current?.builtin ? <option value={NO_RATING}>{copy.noRating}</option> : null}
                </select>
              </label>
              <label className="field">
                <span className="field-label">{copy.allotted}</span>
                <span className="evaluation-allotted-input">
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
                  <span className="evaluation-allotted-unit" aria-hidden="true">{copy.minutesUnit}</span>
                </span>
                <small id="evaluation-allotted-hint" className="evaluation-card-hint">{copy.allottedHint}</small>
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
                  {branchOptions(current?.branchId ?? null).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
                <small id="evaluation-branch-hint" className="evaluation-card-hint">{branches === null ? copy.branchesLoadError : copy.branchHint}</small>
              </label>
            </fieldset>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.saving : copy.save}</button>
              <button className="btn secondary" type="button" onClick={() => setEditing(null)} disabled={pending}><CancelIcon />{copy.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>
      {confirmNode}
    </section>
  );
}
