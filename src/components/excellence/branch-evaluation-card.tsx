"use client";

import { useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, ClipboardIcon, EditIcon, PlusIcon, SaveIcon, StarIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { loadBranchEvaluationResults, removeBranchEvaluation, saveBranchEvaluation, saveEvaluationStars, setBranchEvaluationActive } from "@/features/excellence/evaluation-actions";
import {
  DEFAULT_CRITERIA, EVALUATION_AGGREGATES, EVALUATION_NAME_MAX, EVALUATION_PERIODS, evaluationWindows, RULE_COUNT_MAX, RULE_MEASURES, RULE_MODES, RULES_MAX,
  SCORED_CRITERIA, STARS_MAX, WEIGHT_MAX,
  type BranchEvaluation, type BranchResult, type EvaluationAggregate, type EvaluationError, type EvaluationPeriod, type EvaluationRule,
  type EvaluationWindow, type RuleMeasure, type RuleMode, type ScoredCriterion, type StarValues,
} from "@/features/excellence/evaluation";
import type { TaskTypeCard } from "@/features/excellence/model";
import { DIFFICULTIES, taskTypeName, type TaskType } from "@/features/work/model";
import type { BranchChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Result = { ok: true } | { ok: false; error: EvaluationError };

type RuleDraft = { id: number; measure: RuleMeasure; taskType: string; minRating: string; mode: RuleMode; count: string; stars: string };
type Draft = {
  name: string;
  branchId: string;
  period: EvaluationPeriod;
  periodStart: string;
  periodEnd: string;
  aggregate: EvaluationAggregate;
  taskStars: { enabled: boolean; weight: string };
  volume: { enabled: boolean; weight: string; every: string; stars: string };
  ratings: { enabled: boolean; weight: string };
  timeQuality: { enabled: boolean; weight: string; onTimeStars: string; approvalStars: string };
  comparison: { enabled: boolean };
  rules: { enabled: boolean; weight: string; list: RuleDraft[] };
};

type Editing = { mode: "new" } | { mode: "edit"; id: string };
type Viewing = { evaluation: BranchEvaluation; windows: EvaluationWindow[]; period: string | null; results: BranchResult[] | null; error: string | null };

let nextRuleId = 1;
const ruleDraft = (rule?: EvaluationRule): RuleDraft => ({
  id: nextRuleId++,
  measure: rule?.measure ?? "approved",
  taskType: rule?.taskType ?? "",
  minRating: rule?.minRating === null || rule?.minRating === undefined ? "4" : String(rule.minRating),
  mode: rule?.mode ?? "every",
  count: rule ? String(rule.count) : "5",
  stars: rule ? String(rule.stars) : "1",
});

function toDraft(evaluation: BranchEvaluation | null): Draft {
  const criteria = evaluation?.criteria ?? DEFAULT_CRITERIA;
  return {
    name: evaluation?.name ?? "",
    branchId: evaluation?.branchId ?? "",
    period: evaluation?.period ?? "month",
    periodStart: evaluation?.periodStart ?? "",
    periodEnd: evaluation?.periodEnd ?? "",
    aggregate: evaluation?.aggregate ?? "total",
    taskStars: { enabled: criteria.taskStars.enabled, weight: String(criteria.taskStars.weight) },
    volume: { enabled: criteria.volume.enabled, weight: String(criteria.volume.weight), every: String(criteria.volume.every), stars: String(criteria.volume.stars) },
    ratings: { enabled: criteria.ratings.enabled, weight: String(criteria.ratings.weight) },
    timeQuality: {
      enabled: criteria.timeQuality.enabled, weight: String(criteria.timeQuality.weight),
      onTimeStars: criteria.timeQuality.enabled ? String(criteria.timeQuality.onTimeStars) : "1",
      approvalStars: criteria.timeQuality.enabled ? String(criteria.timeQuality.approvalStars) : "1",
    },
    comparison: { enabled: criteria.comparison.enabled },
    rules: { enabled: criteria.rules.enabled, weight: String(criteria.rules.weight), list: criteria.rules.list.length > 0 ? criteria.rules.list.map(ruleDraft) : [ruleDraft()] },
  };
}

function fromDraft(draft: Draft) {
  const { name, branchId, period, periodStart, periodEnd, aggregate, ...criteria } = draft;
  return {
    name, branchId, period, aggregate,
    periodStart: period === "custom" ? periodStart : null,
    periodEnd: period === "custom" ? periodEnd : null,
    criteria: { ...criteria, rules: { ...criteria.rules, list: criteria.rules.list.map((rule) => ({ measure: rule.measure, taskType: rule.taskType, mode: rule.mode, count: rule.count, stars: rule.stars, minRating: rule.measure === "ratedAtLeast" ? rule.minRating : null })) } },
  };
}

/**
 * Admin profile → "Evaluation" (التقييم, user request 2026-12-17), above
 * "Tasks and Evaluations": the star values of each task type and difficulty,
 * and the Admin's branch evaluations (branches, period, criteria with weights,
 * custom rules) with their results per period. Server actions authorize
 * `evaluations:manage`; scores are calculated on the server.
 */
export function BranchEvaluationCard({ locale, messages, evaluations, stars, types, branches }: Readonly<{
  locale: Locale;
  messages: Messages;
  evaluations: BranchEvaluation[] | null;
  stars: StarValues | null;
  types: TaskTypeCard[] | null;
  branches: BranchChoice[] | null;
}>) {
  const copy = messages.excellence.evaluation;
  const router = useRouter();
  const format = formatters(locale);
  const decimal = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }), [locale]);
  const percent = useMemo(() => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }), [locale]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  const [editingStars, setEditingStars] = useState(false);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [loadingResults, startResults] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const loaded = evaluations !== null && stars !== null;
  const list = evaluations ?? [];
  const typeList = types ?? [];
  const typeName = (key: TaskType | null) => {
    if (key === null) return copy.rules.anyType;
    const card = typeList.find((type) => type.key === key);
    return taskTypeName(key, card?.names, locale, messages.monitor.taskTypes);
  };
  const branchName = (id: string | null) => id === null ? copy.fields.allBranches : (branches ?? []).find((branch) => branch.id === id)?.name ?? messages.excellence.cards.unknownBranch;
  const starsText = (value: number) => fill(copy.results.starsValue, { value: decimal.format(value) });
  const current = editing?.mode === "edit" ? list.find((evaluation) => evaluation.id === editing.id) : undefined;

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

  function openForm(next: Editing) {
    setError(null);
    setDraft(toDraft(next.mode === "edit" ? list.find((evaluation) => evaluation.id === next.id) ?? null : null));
    setEditing(next);
  }

  function submitEvaluation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    perform(() => saveBranchEvaluation(editing.mode === "edit" ? editing.id : null, fromDraft(draft)), () => setEditing(null));
  }

  function submitStars(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const values = {
      types: Object.fromEntries(typeList.map((type) => [type.key, form.get(`type-${type.key}`)])),
      difficulties: Object.fromEntries(DIFFICULTIES.map((difficulty) => [difficulty, form.get(`difficulty-${difficulty}`)])),
    };
    perform(() => saveEvaluationStars(values), () => setEditingStars(false));
  }

  function loadResults(evaluation: BranchEvaluation, period: string | null) {
    // The server offers the periods (as of its clock, Riyadh) and resolves the chosen one.
    setViewing((state) => ({ evaluation, windows: state?.evaluation.id === evaluation.id ? state.windows : [], period, results: null, error: null }));
    startResults(async () => {
      const result = await loadBranchEvaluationResults(evaluation.id, period, locale);
      setViewing((state) => state && state.evaluation.id === evaluation.id
        ? (result.ok ? { ...state, windows: result.windows, period: result.period, results: result.results, error: null } : { ...state, period, results: null, error: copy.errors[result.error] })
        : state);
    });
  }

  async function toggleActive(evaluation: BranchEvaluation) {
    if (evaluation.active && !(await confirm({ title: copy.card.pause, message: fill(copy.confirmPause, { name: evaluation.name }), confirmLabel: copy.card.pause, cancelLabel: copy.form.cancel }))) return;
    perform(() => setBranchEvaluationActive(evaluation.id, !evaluation.active));
  }

  async function remove(evaluation: BranchEvaluation) {
    if (!(await confirm({ title: copy.card.delete, message: fill(copy.confirmDelete, { name: evaluation.name }), confirmLabel: copy.card.delete, cancelLabel: copy.form.cancel, icon: <TrashIcon /> }))) return;
    perform(() => removeBranchEvaluation(evaluation.id));
  }

  const windowLabel = (window: EvaluationWindow) => {
    const middle = window.start + 12 * 60 * 60_000;
    if (window.key === "custom") {
      return fill(copy.card.customRange, { from: format.date(new Date(window.start + 12 * 60 * 60_000).toISOString()), to: format.date(new Date(window.end - 12 * 60 * 60_000).toISOString()) });
    }
    const quarter = /^(\d{4})-Q(\d)$/.exec(window.key);
    if (quarter) return fill(copy.results.quarterLabel, { quarter: format.number(Number(quarter[2])), year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(middle) });
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(middle);
  };
  const periodSummary = (evaluation: BranchEvaluation) => evaluation.period === "custom"
    ? `${copy.periods.custom}: ${evaluationWindows(evaluation, 0).map(windowLabel)[0] ?? "—"}`
    : copy.periods[evaluation.period];
  const enabledCriteria = (evaluation: BranchEvaluation) => SCORED_CRITERIA.filter((key) => evaluation.criteria[key].enabled);
  const ruleSummary = (rule: EvaluationRule) => fill(rule.mode === "every" ? copy.rules.summaryEvery : copy.rules.summaryReach, {
    count: format.number(rule.count),
    measure: rule.measure === "ratedAtLeast" ? `${copy.rules.measures.ratedAtLeast} ${format.number(rule.minRating ?? 0)}` : copy.rules.measures[rule.measure],
    type: typeName(rule.taskType),
    stars: decimal.format(rule.stars),
  });

  const typesSet = typeList.filter((type) => stars?.types[type.key] !== null && stars?.types[type.key] !== undefined).length;

  // ── Form helpers ─────────────────────────────────────────────────────────
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((state) => ({ ...state, [key]: value }));
  const patch = <K extends Exclude<keyof Draft, "name" | "branchId" | "period" | "periodStart" | "periodEnd" | "aggregate">>(key: K, value: Partial<Draft[K]>) =>
    setDraft((state) => ({ ...state, [key]: { ...state[key], ...value } }));
  const patchRule = (id: number, value: Partial<RuleDraft>) =>
    setDraft((state) => ({ ...state, rules: { ...state.rules, list: state.rules.list.map((rule) => (rule.id === id ? { ...rule, ...value } : rule)) } }));

  const weightInput = (key: ScoredCriterion) => (
    <label className="field branch-evaluation-weight">
      <span className="field-label">{copy.fields.weight}</span>
      <span className="evaluation-allotted-input">
        <input className="input" type="number" inputMode="decimal" min={0.01} max={WEIGHT_MAX} step={0.01} required
          value={draft[key].weight} onChange={(event) => patch(key, { weight: event.target.value })} aria-describedby="branch-evaluation-weight-hint" />
        <span className="evaluation-allotted-unit" aria-hidden="true">×</span>
      </span>
    </label>
  );
  const starsInput = (label: string, value: string, onChange: (value: string) => void, required = true, min = 0) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="evaluation-allotted-input">
        <input className="input" type="number" inputMode="decimal" min={min} max={STARS_MAX} step={0.01} required={required} value={value} onChange={(event) => onChange(event.target.value)} />
        <span className="evaluation-allotted-unit" aria-hidden="true">{copy.fields.starsUnit}</span>
      </span>
    </label>
  );
  const criterion = (key: keyof typeof copy.criteria, body?: ReactNode) => (
    <fieldset className={`branch-evaluation-criterion${draft[key].enabled ? " is-on" : ""}`} disabled={pending}>
      <legend className="sr-only">{copy.criteria[key].label}</legend>
      <label className="branch-evaluation-toggle">
        <input type="checkbox" checked={draft[key].enabled} onChange={(event) => patch(key, { enabled: event.target.checked })} />
        <span>
          <strong>{copy.criteria[key].label}</strong>
          <small>{copy.criteria[key].hint}</small>
        </span>
      </label>
      {draft[key].enabled && body ? <div className="branch-evaluation-criterion-body">{body}</div> : null}
    </fieldset>
  );

  const results = viewing?.results ?? null;
  const shownParts = viewing ? enabledCriteria(viewing.evaluation) : [];
  const rate = (value: number | null) => (value === null ? "—" : percent.format(value));

  return (
    <section className="panel evaluation-cards branch-evaluation" aria-labelledby="branch-evaluation-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="branch-evaluation-title">{copy.title}</h2>
          <p>{copy.description}</p>
        </div>
        {loaded && editing === null ? (
          <button className="btn primary" type="button" onClick={() => openForm({ mode: "new" })} disabled={pending}>
            <span aria-hidden="true">＋</span> {copy.add}
          </button>
        ) : null}
      </header>

      <div className="evaluation-cards-body">
        {error && !editing && !editingStars ? <p className="notice tone-danger" role="alert">{error}</p> : null}
        {!loaded ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}

        {stars !== null ? (
          <div className="branch-evaluation-stars">
            <div className="branch-evaluation-stars-head">
              <div>
                <strong>{copy.stars.title}</strong>
                <small>{copy.stars.hint}</small>
              </div>
              <button className="btn sm" type="button" onClick={() => { setError(null); setEditingStars(true); }} disabled={pending || types === null}>
                <StarIcon />{copy.stars.edit}
              </button>
            </div>
            <dl className="branch-evaluation-stars-list">
              {DIFFICULTIES.map((difficulty) => (
                <div key={difficulty}>
                  <dt>{messages.monitor.difficulties[difficulty]}</dt>
                  <dd>{stars.difficulties[difficulty] === null ? copy.stars.notSet : starsText(stars.difficulties[difficulty]!)}</dd>
                </div>
              ))}
              <div>
                <dt>{copy.stars.typesTitle}</dt>
                <dd>{fill(copy.stars.typesSet, { set: format.number(typesSet), total: format.number(typeList.length) })}</dd>
              </div>
            </dl>
          </div>
        ) : null}

        {loaded && list.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : null}

        {list.length > 0 ? (
          <ul className="evaluation-card-list">
            {list.map((evaluation) => (
              <li key={evaluation.id} className={`evaluation-card${evaluation.active ? "" : " is-hidden"}`}>
                <div className="evaluation-card-head">
                  <strong>{evaluation.name}</strong>
                  <span className={`status sm no-dot ${evaluation.active ? "tone-success" : "tone-warning"}`}>{evaluation.active ? copy.card.active : copy.card.paused}</span>
                </div>
                <small className="evaluation-card-photos">{branchName(evaluation.branchId)} · {periodSummary(evaluation)}</small>
                <small className="evaluation-card-photos">{copy.aggregates[evaluation.aggregate]}</small>
                <div className="evaluation-card-tags">
                  {enabledCriteria(evaluation).map((key) => (
                    <span key={key} className="status sm tone-brand no-dot">{fill(copy.card.weightTag, { label: copy.criteria[key].label, weight: decimal.format(evaluation.criteria[key].weight) })}</span>
                  ))}
                  {evaluation.criteria.comparison.enabled ? <span className="status sm tone-neutral no-dot">{copy.criteria.comparison.label}</span> : null}
                </div>
                {evaluation.criteria.rules.enabled ? (
                  <ul className="branch-evaluation-rule-summary">
                    {evaluation.criteria.rules.list.map((rule, index) => <li key={index}>{ruleSummary(rule)}</li>)}
                  </ul>
                ) : null}
                <small>{fill(copy.card.updated, { time: format.dateTime(evaluation.updatedAt) })}</small>
                <div className="evaluation-card-actions">
                  <button className="btn sm primary" type="button" onClick={() => loadResults(evaluation, null)} disabled={pending}>{copy.card.results}</button>
                  <button className="btn sm" type="button" onClick={() => openForm({ mode: "edit", id: evaluation.id })} disabled={pending}>{copy.card.edit}</button>
                  <button className="btn sm" type="button" onClick={() => void toggleActive(evaluation)} disabled={pending}>{evaluation.active ? copy.card.pause : copy.card.resume}</button>
                  <button className="btn sm danger" type="button" onClick={() => void remove(evaluation)} disabled={pending}>{copy.card.delete}</button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <p className="evaluation-cards-note">{copy.note}</p>
      </div>

      {/* Star values of task types and difficulties. */}
      <FleetModal open={editingStars} onClose={() => setEditingStars(false)} titleId="branch-evaluation-stars-title" title={copy.stars.dialogTitle}
        description={copy.stars.dialogHint} wide busy={pending} icon={<StarIcon />} className="evaluation-card-dialog">
        {editingStars && stars ? (
          <form className="evaluation-card-form" onSubmit={submitStars} aria-labelledby="branch-evaluation-stars-title">
            <p className="evaluation-card-hint">{copy.stars.example}</p>
            <fieldset className="branch-evaluation-grid" disabled={pending}>
              <legend className="field-label">{copy.stars.difficultyTitle}</legend>
              {DIFFICULTIES.map((difficulty) => (
                <label key={difficulty} className="field">
                  <span className="field-label">{messages.monitor.difficulties[difficulty]}</span>
                  <span className="evaluation-allotted-input">
                    <input className="input" name={`difficulty-${difficulty}`} type="number" inputMode="decimal" min={0} max={STARS_MAX} step={0.01}
                      placeholder={copy.stars.notSet} defaultValue={stars.difficulties[difficulty] ?? ""} />
                    <span className="evaluation-allotted-unit" aria-hidden="true">{copy.fields.starsUnit}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset className="branch-evaluation-grid" disabled={pending}>
              <legend className="field-label">{copy.stars.typesTitle}</legend>
              {typeList.map((type) => (
                <label key={type.key} className="field">
                  <span className="field-label">{typeName(type.key)}{type.hidden ? ` (${copy.stars.hidden})` : ""}</span>
                  <span className="evaluation-allotted-input">
                    <input className="input" name={`type-${type.key}`} type="number" inputMode="decimal" min={0} max={STARS_MAX} step={0.01}
                      placeholder={copy.stars.notSet} defaultValue={stars.types[type.key] ?? ""} />
                    <span className="evaluation-allotted-unit" aria-hidden="true">{copy.fields.starsUnit}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.form.saving : copy.form.save}</button>
              <button className="btn secondary" type="button" onClick={() => setEditingStars(false)} disabled={pending}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>

      {/* Add or edit an evaluation. */}
      <FleetModal open={editing !== null} onClose={() => setEditing(null)} titleId="branch-evaluation-form-title"
        title={current ? fill(copy.form.editTitle, { name: current.name }) : copy.form.newTitle} description={copy.form.hint}
        wide busy={pending} icon={current ? <EditIcon /> : <ClipboardIcon />} className="evaluation-card-dialog">
        {editing ? (
          <form className="evaluation-card-form" onSubmit={submitEvaluation} aria-labelledby="branch-evaluation-form-title">
            <fieldset className="evaluation-settings" disabled={pending}>
              <label className="field">
                <span className="field-label">{copy.fields.name}</span>
                <input className="input" required minLength={2} maxLength={EVALUATION_NAME_MAX} value={draft.name} onChange={(event) => set("name", event.target.value)} autoComplete="off" autoFocus />
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.branch}</span>
                <select className="select" value={draft.branchId} onChange={(event) => set("branchId", event.target.value)}>
                  <option value="">{copy.fields.allBranches}</option>
                  {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  {draft.branchId && !(branches ?? []).some((branch) => branch.id === draft.branchId) ? <option value={draft.branchId}>{branchName(draft.branchId)}</option> : null}
                </select>
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.period}</span>
                <select className="select" value={draft.period} onChange={(event) => set("period", event.target.value as EvaluationPeriod)}>
                  {EVALUATION_PERIODS.map((period) => <option key={period} value={period}>{copy.periods[period]}</option>)}
                </select>
              </label>
              {draft.period === "custom" ? (
                <>
                  <label className="field">
                    <span className="field-label">{copy.fields.periodStart}</span>
                    <input className="input" type="date" required value={draft.periodStart} onChange={(event) => set("periodStart", event.target.value)} />
                  </label>
                  <label className="field">
                    <span className="field-label">{copy.fields.periodEnd}</span>
                    <input className="input" type="date" required min={draft.periodStart || undefined} value={draft.periodEnd} onChange={(event) => set("periodEnd", event.target.value)} />
                  </label>
                </>
              ) : null}
              <label className="field">
                <span className="field-label">{copy.fields.aggregate}</span>
                <select className="select" value={draft.aggregate} onChange={(event) => set("aggregate", event.target.value as EvaluationAggregate)} aria-describedby="branch-evaluation-aggregate-hint">
                  {EVALUATION_AGGREGATES.map((aggregate) => <option key={aggregate} value={aggregate}>{copy.aggregates[aggregate]}</option>)}
                </select>
                <small id="branch-evaluation-aggregate-hint" className="evaluation-card-hint">{copy.aggregateHints[draft.aggregate]}</small>
              </label>
            </fieldset>

            <div className="branch-evaluation-criteria" role="group" aria-labelledby="branch-evaluation-criteria-title">
              <div>
                <strong id="branch-evaluation-criteria-title" className="field-label">{copy.fields.criteria}</strong>
                <p className="evaluation-card-hint">{copy.fields.criteriaHint} <span id="branch-evaluation-weight-hint">({copy.fields.weight}: {copy.fields.weightHint})</span></p>
              </div>
              {criterion("taskStars", <div className="branch-evaluation-row">{weightInput("taskStars")}</div>)}
              {criterion("volume", (
                <div className="branch-evaluation-row">
                  <label className="field">
                    <span className="field-label">{copy.volumeEvery}</span>
                    <span className="evaluation-allotted-input">
                      <input className="input" type="number" inputMode="numeric" min={1} max={RULE_COUNT_MAX} step={1} required value={draft.volume.every} onChange={(event) => patch("volume", { every: event.target.value })} />
                      <span className="evaluation-allotted-unit branch-evaluation-unit-wide" aria-hidden="true">{copy.volumeTasks}</span>
                    </span>
                  </label>
                  {starsInput(copy.volumeEquals, draft.volume.stars, (value) => patch("volume", { stars: value }), true, 0.01)}
                  {weightInput("volume")}
                </div>
              ))}
              {criterion("ratings", <div className="branch-evaluation-row">{weightInput("ratings")}</div>)}
              {criterion("timeQuality", (
                <div className="branch-evaluation-row">
                  {starsInput(copy.onTimeStars, draft.timeQuality.onTimeStars, (value) => patch("timeQuality", { onTimeStars: value }))}
                  {starsInput(copy.approvalStars, draft.timeQuality.approvalStars, (value) => patch("timeQuality", { approvalStars: value }))}
                  {weightInput("timeQuality")}
                </div>
              ))}
              {criterion("comparison")}
              {criterion("rules", (
                <>
                  <div className="branch-evaluation-row">{weightInput("rules")}</div>
                  <ol className="branch-evaluation-rules">
                    {draft.rules.list.map((rule, index) => (
                      <li key={rule.id} className="branch-evaluation-rule">
                        <span className="branch-evaluation-rule-index" aria-hidden="true">{format.number(index + 1)}</span>
                        <label className="field">
                          <span className="field-label">{copy.rules.mode}</span>
                          <select className="select" value={rule.mode} onChange={(event) => patchRule(rule.id, { mode: event.target.value as RuleMode })}>
                            {RULE_MODES.map((mode) => <option key={mode} value={mode}>{copy.rules.modes[mode]}</option>)}
                          </select>
                        </label>
                        <label className="field">
                          <span className="field-label">{copy.rules.count}</span>
                          <input className="input" type="number" inputMode="numeric" min={1} max={RULE_COUNT_MAX} step={1} required value={rule.count} onChange={(event) => patchRule(rule.id, { count: event.target.value })} />
                        </label>
                        <label className="field">
                          <span className="field-label">{copy.rules.measure}</span>
                          <select className="select" value={rule.measure} onChange={(event) => patchRule(rule.id, { measure: event.target.value as RuleMeasure })}>
                            {RULE_MEASURES.map((measure) => <option key={measure} value={measure}>{copy.rules.measures[measure]}</option>)}
                          </select>
                        </label>
                        {rule.measure === "ratedAtLeast" ? (
                          <label className="field">
                            <span className="field-label">{copy.rules.minRating}</span>
                            <select className="select" value={rule.minRating} onChange={(event) => patchRule(rule.id, { minRating: event.target.value })}>
                              {[5, 4, 3, 2, 1].map((value) => <option key={value} value={value}>{fill(messages.excellence.cards.ratingOption, { value: format.number(value) })}</option>)}
                            </select>
                          </label>
                        ) : null}
                        <label className="field">
                          <span className="field-label">{copy.rules.taskType}</span>
                          <select className="select" value={rule.taskType} onChange={(event) => patchRule(rule.id, { taskType: event.target.value })}>
                            <option value="">{copy.rules.anyType}</option>
                            {typeList.map((type) => <option key={type.key} value={type.key}>{typeName(type.key)}</option>)}
                            {rule.taskType && !typeList.some((type) => type.key === rule.taskType) ? <option value={rule.taskType}>{typeName(rule.taskType)}</option> : null}
                          </select>
                        </label>
                        {starsInput(copy.rules.stars, rule.stars, (value) => patchRule(rule.id, { stars: value }), true, 0.01)}
                        <button className="btn sm danger branch-evaluation-rule-remove" type="button" onClick={() => setDraft((state) => ({ ...state, rules: { ...state.rules, list: state.rules.list.filter((item) => item.id !== rule.id) } }))}
                          disabled={draft.rules.list.length <= 1} aria-label={`${copy.rules.remove} ${format.number(index + 1)}`}>
                          <TrashIcon />
                        </button>
                      </li>
                    ))}
                  </ol>
                  <button className="btn sm" type="button" onClick={() => setDraft((state) => ({ ...state, rules: { ...state.rules, list: [...state.rules.list, ruleDraft()] } }))}
                    disabled={draft.rules.list.length >= RULES_MAX}>
                    <PlusIcon />{copy.rules.add}
                  </button>
                  {draft.rules.list.length >= RULES_MAX ? <small className="evaluation-card-hint">{fill(copy.rules.limit, { max: format.number(RULES_MAX) })}</small> : null}
                </>
              ))}
            </div>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.form.saving : copy.form.save}</button>
              <button className="btn secondary" type="button" onClick={() => setEditing(null)} disabled={pending}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>

      {/* Results of one evaluation for one period. */}
      <FleetModal open={viewing !== null} onClose={() => setViewing(null)} titleId="branch-evaluation-results-title"
        title={viewing ? fill(copy.results.title, { name: viewing.evaluation.name }) : ""} wide busy={false} icon={<StarIcon />} className="evaluation-card-dialog branch-evaluation-results">
        {viewing ? (
          <div className="evaluation-card-form">
            <div className="evaluation-settings">
              <label className="field">
                <span className="field-label">{copy.results.period}</span>
                <select className="select" value={viewing.period ?? ""} disabled={loadingResults} onChange={(event) => loadResults(viewing.evaluation, event.target.value)}>
                  {viewing.period === null ? <option value="" disabled>{copy.results.loading}</option> : null}
                  {viewing.windows.map((window) => <option key={window.key} value={window.key}>{windowLabel(window)}</option>)}
                </select>
              </label>
            </div>
            <p className="evaluation-card-hint">{fill(copy.results.aggregateNote, { aggregate: copy.aggregates[viewing.evaluation.aggregate] })}</p>
            {viewing.error ? <p className="notice tone-danger" role="alert">{viewing.error}</p> : null}
            {loadingResults || (results === null && !viewing.error) ? <p className="notice" role="status">{copy.results.loading}</p> : null}
            {!loadingResults && results !== null && results.length === 0 ? <p className="empty-state centered">{copy.results.empty}</p> : null}
            {!loadingResults && results !== null && results.length > 0 ? (
              <div className="branch-evaluation-table-wrap">
                <table className="branch-evaluation-table">
                  <thead>
                    <tr>
                      <th scope="col">{copy.results.rank}</th>
                      <th scope="col">{copy.results.branch}</th>
                      <th scope="col">{copy.results.total}</th>
                      {shownParts.map((key) => <th key={key} scope="col">{copy.criteria[key].label}</th>)}
                      <th scope="col">{copy.results.approved}</th>
                      <th scope="col">{copy.results.rating}</th>
                      <th scope="col">{copy.results.onTime}</th>
                      <th scope="col">{copy.results.approval}</th>
                      <th scope="col">{copy.results.activeWorkers}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((row) => (
                      <tr key={row.branchId}>
                        <td>{row.rank === null ? copy.results.noRank : format.number(row.rank)}</td>
                        <th scope="row">{row.branchName}</th>
                        <td><strong>{starsText(row.score.total)}</strong></td>
                        {shownParts.map((key) => <td key={key}>{decimal.format(row.score.parts[key] ?? 0)}</td>)}
                        <td>{format.number(row.score.facts.approved)}</td>
                        <td>{row.score.facts.averageRating === null ? "—" : decimal.format(row.score.facts.averageRating)}</td>
                        <td>{rate(row.score.facts.onTimeRate)}</td>
                        <td>{rate(row.score.facts.approvalRate)}</td>
                        <td>{format.number(row.activeWorkers)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {!loadingResults && results !== null && viewing.evaluation.criteria.comparison.enabled ? results.map((row) => (
              <details key={row.branchId} className="branch-evaluation-workers" open={results.length === 1}>
                <summary>{fill(copy.results.workersTitle, { branch: row.branchName })}</summary>
                {row.workers.length === 0 ? <p className="evaluation-card-hint">{copy.results.noWorkers}</p> : (
                  <div className="branch-evaluation-table-wrap">
                    <table className="branch-evaluation-table">
                      <thead>
                        <tr>
                          <th scope="col">{copy.results.rank}</th>
                          <th scope="col">{copy.results.worker}</th>
                          <th scope="col">{copy.results.total}</th>
                          {shownParts.map((key) => <th key={key} scope="col">{copy.criteria[key].label}</th>)}
                          <th scope="col">{copy.results.finished}</th>
                          <th scope="col">{copy.results.approved}</th>
                          <th scope="col">{copy.results.rating}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {row.workers.map((worker) => (
                          <tr key={worker.id}>
                            <td>{worker.rank === null ? copy.results.noRank : format.number(worker.rank)}</td>
                            <th scope="row">{worker.name}</th>
                            <td><strong>{starsText(worker.score.total)}</strong></td>
                            {shownParts.map((key) => <td key={key}>{decimal.format(worker.score.parts[key] ?? 0)}</td>)}
                            <td>{format.number(worker.score.facts.finished)}</td>
                            <td>{format.number(worker.score.facts.approved)}</td>
                            <td>{worker.score.facts.averageRating === null ? "—" : decimal.format(worker.score.facts.averageRating)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </details>
            )) : null}
            <ModalActions>
              <button className="btn secondary" type="button" onClick={() => setViewing(null)}><CancelIcon />{copy.results.close}</button>
            </ModalActions>
          </div>
        ) : null}
      </FleetModal>
      {confirmNode}
    </section>
  );
}
