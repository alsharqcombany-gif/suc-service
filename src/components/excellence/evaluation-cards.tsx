"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters } from "@/components/fleet/format";
import { addTaskType, removeTaskType, renameAddedTaskType, saveEvaluationCard, setTaskTypeVisibility } from "@/features/excellence/actions";
import { RATING_MAX, RATING_MIN, type RatingError, type TaskTypeCard } from "@/features/excellence/model";
import { MAX_PHOTOS, TASK_TYPE_NAME_MAX, taskTypeName, type PhotoMinimums, type TaskType } from "@/features/work/model";
import { locales, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

const RATING_VALUES = Array.from({ length: RATING_MAX - RATING_MIN + 1 }, (_, index) => RATING_MIN + index);
/** Radio value meaning "no rating" (built-in types only). */
const NO_RATING = "none";
const RTL_LOCALES: readonly Locale[] = ["ar", "ur"];

type Editing = { mode: "new" } | { mode: "edit"; key: TaskType };
type Result = { ok: true } | { ok: false; error: RatingError };

/**
 * Admin profile → "Tasks and Evaluations" (المهام والتقييمات): every task
 * type Workers can choose, built-in or added by the Admin, with its 1–5
 * rating and photo minimums. The Admin adds types (names in the four
 * languages, a rating, and "before"/"after" photo minimums, 0 = optional),
 * edits added types (names, photos) and ratings, hides or shows any type, and deletes an added type that no
 * task uses. Server actions authorize `evaluations:manage`.
 */
export function EvaluationCards({ locale, messages, types }: Readonly<{ locale: Locale; messages: Messages; types: TaskTypeCard[] | null }>) {
  const copy = messages.excellence.cards;
  const router = useRouter();
  const format = formatters(locale);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const cards = types ?? [];
  const nameOf = (card: TaskTypeCard) => taskTypeName(card.key, card.names, locale, messages.monitor.taskTypes);
  const current = editing?.mode === "edit" ? cards.find((card) => card.key === editing.key) : undefined;
  const askNames = editing?.mode === "new" || (current !== undefined && !current.builtin);
  const photoSummary = (min: PhotoMinimums) => min.before === 0 && min.after === 0
    ? copy.photosNone
    : fill(copy.photosSummary, { before: format.number(min.before), after: format.number(min.after) });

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
    if (editing.mode === "new") {
      perform(() => addTaskType(names, rating, photos), () => setEditing(null));
      return;
    }
    const key = editing.key;
    perform(async () => {
      if (askNames) {
        const renamed = await renameAddedTaskType(key, names, photos);
        if (!renamed.ok) return renamed;
      }
      return saveEvaluationCard(key, rating);
    }, () => setEditing(null));
  }

  function toggleHidden(card: TaskTypeCard) {
    if (!card.hidden && !window.confirm(fill(copy.confirmHide, { type: nameOf(card) }))) return;
    perform(() => setTaskTypeVisibility(card.key, !card.hidden));
  }

  function remove(card: TaskTypeCard) {
    if (!window.confirm(fill(copy.confirmDelete, { type: nameOf(card) }))) return;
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
        {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        {types === null ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}

        {editing && (editing.mode === "new" || current) ? (
          <form key={editing.mode === "edit" ? editing.key : "new"} className="evaluation-card-form" onSubmit={submit} aria-labelledby="evaluation-card-form-title">
            <h3 id="evaluation-card-form-title">{current ? fill(copy.editTitle, { type: nameOf(current) }) : copy.newTitle}</h3>
            {editing.mode === "new" ? <p className="evaluation-card-hint">{copy.newHint}</p> : null}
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
            <fieldset className="field evaluation-rating-field" disabled={pending}>
              <legend className="field-label">{copy.rating}</legend>
              <div className="evaluation-rating-options">
                {RATING_VALUES.map((value) => (
                  <label key={value} className="evaluation-rating-option">
                    <input type="radio" name="rating" value={value} required defaultChecked={current?.rating === value} />
                    <span aria-hidden="true">{format.number(value)}</span>
                    <span className="sr-only">{fill(copy.ratingOption, { value: format.number(value) })}</span>
                  </label>
                ))}
                {current?.builtin ? (
                  <label className="evaluation-rating-option is-none">
                    <input type="radio" name="rating" value={NO_RATING} required defaultChecked={current.rating === null} />
                    <span aria-hidden="true">{copy.noRating}</span>
                    <span className="sr-only">{copy.noRating}</span>
                  </label>
                ) : null}
              </div>
            </fieldset>
            <div className="evaluation-card-actions">
              <button className="btn primary" type="submit" disabled={pending}>{pending ? copy.saving : copy.save}</button>
              <button className="btn" type="button" onClick={() => setEditing(null)} disabled={pending}>{copy.cancel}</button>
            </div>
          </form>
        ) : null}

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
                <div className="evaluation-card-tags">
                  <span className="status sm tone-neutral no-dot">{card.builtin ? copy.builtin : copy.added}</span>
                  {card.hidden ? <span className="status sm tone-warning no-dot">{copy.hidden}</span> : null}
                </div>
                <small>{fill(copy.updated, { time: format.dateTime(card.updatedAt) })}</small>
                <div className="evaluation-card-actions">
                  <button className="btn sm" type="button" onClick={() => open({ mode: "edit", key: card.key })} disabled={pending}>{copy.edit}</button>
                  <button className="btn sm" type="button" onClick={() => toggleHidden(card)} disabled={pending}>{card.hidden ? copy.show : copy.hide}</button>
                  {!card.builtin ? <button className="btn sm danger" type="button" onClick={() => remove(card)} disabled={pending}>{copy.delete}</button> : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <p className="evaluation-cards-note">{copy.note}</p>
      </div>
    </section>
  );
}
