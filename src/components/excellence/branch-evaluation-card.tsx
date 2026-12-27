"use client";

import { useId, useMemo, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { fill, formatters, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { FleetModal, ModalActions, ModalTabPanel, ModalTabs } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, ClipboardIcon, EditIcon, NextIcon, PlusIcon, SaveIcon, StarIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { loadBranchEvaluationResults, removeBranchEvaluation, saveBranchEvaluation, setBranchEvaluationActive } from "@/features/excellence/evaluation-actions";
import {
  DAILY_COUNT_MAX, DEFAULT_CRITERIA, EVALUATION_BRANCHES_MAX, EVALUATION_NAME_MAX, EVALUATION_PERIODS, EVALUATION_SCOPES,
  EVALUATION_WORKERS_MAX, evaluationWindows, HARD_FROM_MAX, historyUnitOf, POINTS_MAX, SCORED_CRITERIA, STAR_SCALE,
  type BranchEvaluation, type BranchResult, type EvaluationError, type EvaluationPeriod, type EvaluationScope,
  type EvaluationWindow, type GroupWorkerResult, type ScoredCriterion, type StarValues,
} from "@/features/excellence/evaluation";
import type { EvaluationWorkerChoice } from "@/features/excellence/evaluation-server";
import { MultiSelect, type MultiSelectChoice } from "@/components/fleet/multi-select";
import type { TaskTypeCard } from "@/features/excellence/model";
import { taskTypeName } from "@/features/work/model";
import type { BranchChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { RecordGrid, RecordTile, SectionToolbar } from "@/components/layout/record-tile";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { FormSection, InputWithUnit, useTabbedForm } from "@/components/fleet/form-layout";
import { useContentText } from "@/components/i18n/content-text";

type Result = { ok: true } | { ok: false; error: EvaluationError };

/** Every criterion is on or off; its values are typed text. */
type Base = { enabled: boolean };

type Draft = {
  name: string;
  scope: EvaluationScope;
  branchIds: string[];
  workerIds: string[];
  period: EvaluationPeriod;
  periodStart: string;
  periodEnd: string;
  /** Points of each task type, as typed ("" = none), and of any other type (a Driver's trips). */
  taskPoints: { types: Record<string, string>; other: string };
  volume: Base & { hardFrom: string; hardShare: string; followupPoints: boolean; followupMax: string };
  target: Base & { tasks: string; points: string };
  stars: Base & { points: string };
  timeQuality: Base & { onTimePoints: string; approvalPoints: string };
};

type Editing = { mode: "new" } | { mode: "edit"; id: string };
type Viewing = { evaluation: BranchEvaluation; windows: EvaluationWindow[]; period: string | null; results: BranchResult[] | null; workers: GroupWorkerResult[]; error: string | null; historyWorker: string | null };

const base = (criterion: { enabled: boolean }): Base => ({ enabled: criterion.enabled });

function toDraft(evaluation: BranchEvaluation | null): Draft {
  const criteria = evaluation?.criteria ?? DEFAULT_CRITERIA;
  return {
    name: evaluation?.name ?? "",
    scope: evaluation?.scope ?? "branches",
    branchIds: [...(evaluation?.branchIds ?? [])],
    workerIds: [...(evaluation?.workerIds ?? [])],
    period: evaluation?.period ?? "month",
    periodStart: evaluation?.periodStart ?? "",
    periodEnd: evaluation?.periodEnd ?? "",
    taskPoints: { types: Object.fromEntries(Object.entries(criteria.taskPoints.types).map(([key, value]) => [key, String(value)])), other: criteria.taskPoints.other > 0 ? String(criteria.taskPoints.other) : "" },
    volume: {
      ...base(criteria.volume), hardFrom: String(criteria.volume.hardFrom), hardShare: String(criteria.volume.hardShare),
      followupPoints: criteria.volume.followupPoints, followupMax: String(criteria.volume.followupMax),
    },
    target: { ...base(criteria.target), tasks: String(criteria.target.tasks), points: String(criteria.target.points) },
    stars: { ...base(criteria.stars), points: String(criteria.stars.points) },
    timeQuality: {
      ...base(criteria.timeQuality),
      onTimePoints: criteria.timeQuality.enabled ? String(criteria.timeQuality.onTimePoints) : "1",
      approvalPoints: criteria.timeQuality.enabled ? String(criteria.timeQuality.approvalPoints) : "1",
    },
  };
}

function fromDraft(draft: Draft) {
  const { name, scope, branchIds, workerIds, period, periodStart, periodEnd, ...criteria } = draft;
  return {
    name, scope, period,
    branchIds: scope === "branches" ? branchIds : [],
    workerIds: scope !== "branches" ? workerIds : [],
    // No branch calculation choice (removed 2026-12-19): a branch is scored on all its Workers' tasks together.
    aggregate: "total",
    periodStart: period === "custom" ? periodStart : null,
    periodEnd: period === "custom" ? periodEnd : null,
    criteria,
  };
}

/**
 * Admin Settings → "Evaluation" (التقييم, user request 2026-12-17), above
 * "Tasks and Evaluations": the star values of each task type,
 * and the Admin's evaluations (every branch, chosen branches or chosen
 * Workers; period; criteria with weights) with their results per period. Server actions authorize
 * `evaluations:manage`; scores are calculated on the server.
 */
export function BranchEvaluationCard({ locale, messages, evaluations, stars, types, branches, workers }: Readonly<{
  locale: Locale;
  messages: Messages;
  evaluations: BranchEvaluation[] | null;
  stars: StarValues | null;
  types: TaskTypeCard[] | null;
  branches: BranchChoice[] | null;
  workers: EvaluationWorkerChoice[] | null;
}>) {
  const tx = useContentText();
  const copy = messages.excellence.evaluation;
  const scopeLabelId = useId();
  const router = useRouter();
  const format = formatters(locale);
  const decimal = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }), [locale]);
  const percent = useMemo(() => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }), [locale]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  /** The criterion whose settings window is open, and the draft to go back to on Cancel. */
  const [settings, setSettings] = useState<{ key: ScoredCriterion; before: Draft; error: string | null } | null>(null);
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [loadingResults, startResults] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const loaded = evaluations !== null && stars !== null;
  const list = evaluations ?? [];
  const branchName = (id: string | null) => id === null ? copy.fields.allBranches : tx((branches ?? []).find((branch) => branch.id === id)?.name) ?? messages.excellence.cards.unknownBranch;
  const unknownPerson = (scope: EvaluationScope) => (scope === "drivers" ? copy.fields.unknownDriver : copy.fields.unknownWorker);
  const personName = (scope: EvaluationScope) => (id: string) => (workers ?? []).find((worker) => worker.id === id)?.name ?? unknownPerson(scope);
  /** Up to three names, then "+N". */
  const listFormat = useMemo(() => new Intl.ListFormat(locale, { style: "narrow", type: "unit" }), [locale]);
  const names = (list: readonly string[]) => list.length <= 3 ? listFormat.format(list) : fill(copy.fields.andMore, { names: listFormat.format(list.slice(0, 3)), count: format.number(list.length - 3) });
  const scopeSummary = (evaluation: BranchEvaluation) => evaluation.scope !== "branches"
    ? `${fill(evaluation.scope === "drivers" ? copy.fields.driversCount : copy.fields.workersCount, { count: format.number(evaluation.workerIds.length) })}: ${names(evaluation.workerIds.map(personName(evaluation.scope)))}`
    : evaluation.branchIds.length === 0 ? copy.fields.allBranches : names(evaluation.branchIds.map(branchName));
  // Choices keep entries already saved that are no longer offered (removed branch / account), so the Admin can see and remove them.
  const branchChoices: MultiSelectChoice[] = [
    ...(branches ?? []).map((branch) => ({ id: branch.id, label: tx(branch.name) })),
    ...draft.branchIds.filter((id) => !(branches ?? []).some((branch) => branch.id === id)).map((id) => ({ id, label: branchName(id) })),
  ];
  const forDrivers = draft.scope === "drivers";
  const workerChoices: MultiSelectChoice[] = [
    ...(workers ?? []).filter((worker) => worker.role === (forDrivers ? "driver" : "worker")).map((worker) => ({ id: worker.id, label: worker.name, group: worker.branchId === null ? copy.fields.noBranch : branchName(worker.branchId) }))
      .sort((a, b) => a.group.localeCompare(b.group, locale)),
    ...draft.workerIds.filter((id) => !(workers ?? []).some((worker) => worker.id === id)).map((id) => ({ id, label: unknownPerson(draft.scope) })),
  ];
  /** Why a Worker's total is lower than their criteria add up to. */
  const penaltyNote = (stars: number) => (stars > 0 ? <small className="evaluation-penalty">{fill(messages.operations.penalty.note, { stars: format.number(stars) })}</small> : null);
  const typeName = (key: string) => {
    const card = (types ?? []).find((type) => type.key === key);
    return tx(taskTypeName(key, card?.names, locale, messages.monitor.taskTypes));
  };
  const current = editing?.mode === "edit" ? list.find((evaluation) => evaluation.id === editing.id) : undefined;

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

  // Two tabs (user request 2026-12-19, long dialogs): the evaluation's general settings, then its criteria.
  const evaluationTabs = useTabbedForm<"general" | "criteria">("general");

  function openForm(next: Editing) {
    setError(null);
    evaluationTabs.setTab("general");
    setDraft(toDraft(next.mode === "edit" ? list.find((evaluation) => evaluation.id === next.id) ?? null : null));
    setEditing(next);
  }

  /** "Next" on the general tab: checks that tab's fields, then opens the criteria tab. */
  function continueToCriteria(event: MouseEvent<HTMLButtonElement>) {
    const panel = event.currentTarget.form?.querySelector<HTMLElement>('[data-tab="general"]');
    const fields = Array.from(panel?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea") ?? []);
    const invalid = fields.find((field) => !field.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    if (draft.scope !== "branches" && draft.workerIds.length === 0) {
      setError(copy.errors.invalidWorkers);
      return;
    }
    setError(null);
    evaluationTabs.setTab("criteria");
  }

  function submitEvaluation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    perform(() => saveBranchEvaluation(editing.mode === "edit" ? editing.id : null, fromDraft(draft)), () => setEditing(null));
  }

  function loadResults(evaluation: BranchEvaluation, period: string | null) {
    // The server offers the periods (as of its clock, Riyadh) and resolves the chosen one.
    setViewing((state) => ({
      evaluation, windows: state?.evaluation.id === evaluation.id ? state.windows : [], period, results: null, workers: [], error: null,
      historyWorker: state?.evaluation.id === evaluation.id ? state.historyWorker : null,
    }));
    startResults(async () => {
      const result = await loadBranchEvaluationResults(evaluation.id, period, locale).catch(() => ({ ok: false as const, error: "failed" as const }));
      setViewing((state) => state && state.evaluation.id === evaluation.id
        ? (result.ok ? { ...state, windows: result.windows, period: result.period, results: result.results, workers: result.workers, error: null } : { ...state, period, results: null, workers: [], error: copy.errors[result.error] })
        : state);
    });
  }

  async function toggleActive(evaluation: BranchEvaluation) {
    if (evaluation.active && !(await confirm({ title: copy.card.pause, message: fill(copy.confirmPause, { name: tx(evaluation.name) }), confirmLabel: copy.card.pause, cancelLabel: copy.form.cancel }))) return;
    perform(() => setBranchEvaluationActive(evaluation.id, !evaluation.active));
  }

  async function remove(evaluation: BranchEvaluation) {
    if (!(await confirm({ title: copy.card.delete, message: fill(copy.confirmDelete, { name: tx(evaluation.name) }), confirmLabel: copy.card.delete, cancelLabel: copy.form.cancel, icon: <TrashIcon /> }))) return;
    perform(() => removeBranchEvaluation(evaluation.id));
  }

  const windowLabel = (window: EvaluationWindow) => {
    const middle = window.start + 12 * 60 * 60_000;
    if (window.key === "custom") {
      return fill(copy.card.customRange, { from: format.date(new Date(window.start + 12 * 60 * 60_000).toISOString()), to: format.date(new Date(window.end - 12 * 60 * 60_000).toISOString()) });
    }
    const quarter = /^(\d{4})-Q(\d)$/.exec(window.key);
    if (/^\d{4}$/.test(window.key)) return fill(copy.results.yearLabel, { year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(middle) });
    if (quarter) return fill(copy.results.quarterLabel, { quarter: format.number(Number(quarter[2])), year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(middle) });
    return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(middle);
  };
  const periodSummary = (evaluation: BranchEvaluation) => evaluation.period === "custom"
    ? `${copy.periods.custom}: ${evaluationWindows(evaluation, 0).map(windowLabel)[0] ?? "—"}`
    : copy.periods[evaluation.period];
  const enabledCriteria = (evaluation: BranchEvaluation) => SCORED_CRITERIA.filter((key) => evaluation.criteria[key].enabled);
  const criteriaSummary = (evaluation: BranchEvaluation) => [
    evaluation.criteria.volume.enabled ? fill(copy.taskPointsSummary, {
      types: listFormat.format([
        ...Object.entries(evaluation.criteria.taskPoints.types).map(([key, points]) => `${typeName(key)} ${decimal.format(points)}`),
        ...(evaluation.criteria.taskPoints.other > 0 ? [`${copy.taskPointsOther} ${decimal.format(evaluation.criteria.taskPoints.other)}`] : []),
      ]),
    }) : null,
    evaluation.criteria.target.enabled ? fill(copy.targetSummary, { tasks: format.number(evaluation.criteria.target.tasks) }) : null,
  ].filter((line): line is string => line !== null);

  // ── Form helpers ─────────────────────────────────────────────────────────
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((state) => ({ ...state, [key]: value }));
  const patch = <K extends Exclude<keyof Draft, "name" | "scope" | "branchIds" | "workerIds" | "period" | "periodStart" | "periodEnd">>(key: K, value: Partial<Draft[K]>) =>
    setDraft((state) => ({ ...state, [key]: { ...state[key], ...value } }));

  /** A number field of the form (unit after the value; optional hint under it). */
  const numberField = (label: string, unit: string, value: string, onChange: (value: string) => void, limits: Readonly<{ min: number; max: number; step: number }>, hint?: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <InputWithUnit unit={unit}>
        <input className="input" type="number" inputMode={limits.step < 1 ? "decimal" : "numeric"} min={limits.min} max={limits.max} step={limits.step} required
          value={value} onChange={(event) => onChange(event.target.value)} />
      </InputWithUnit>
      {hint ? <small className="field-hint">{hint}</small> : null}
    </label>
  );
  const POINTS_FIELD = { min: 0.01, max: POINTS_MAX, step: 0.01 };
  /**
   * One line per criterion: on or off, what it pays now, and the button to its settings. The settings open in a window of
   * their own, by themselves when the criterion is turned on (user request 2026-12-27).
   */
  const criterion = (key: ScoredCriterion) => (
    <fieldset key={key} className={`branch-evaluation-criterion${draft[key].enabled ? " is-on" : ""}`} disabled={pending}>
      <legend className="sr-only">{copy.criteria[key].label}</legend>
      <label className="branch-evaluation-toggle">
        <input type="checkbox" checked={draft[key].enabled} onChange={(event) => { if (event.target.checked) openSettings(key); else patch(key, { enabled: false }); }} />
        <span>
          <strong>{copy.criteria[key].label}</strong>
          <small>{copy.criteria[key].hint}</small>
        </span>
      </label>
      {draft[key].enabled ? (
        <div className="branch-evaluation-summary">
          <span>{settingsSummary(key)}</span>
          <button className="btn sm secondary" type="button" onClick={() => openSettings(key)} aria-label={`${copy.settings.edit}: ${copy.criteria[key].label}`}><EditIcon />{copy.settings.edit}</button>
        </div>
      ) : null}
    </fieldset>
  );
  function openSettings(key: ScoredCriterion) {
    setSettings({ key, before: draft, error: null });
    patch(key, { enabled: true });
  }
  /** Cancel: the criterion as it was before the window opened (off again when it was just turned on). */
  function cancelSettings() {
    if (!settings) return;
    const { key, before } = settings;
    setDraft((state) => ({ ...state, [key]: before[key], taskPoints: before.taskPoints }));
    setSettings(null);
  }
  function applySettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;
    const paysNothing = settings.key === "volume" ? ![...Object.values(draft.taskPoints.types), draft.taskPoints.other].some((value) => Number(value) > 0)
      : settings.key === "timeQuality" ? !(Number(draft.timeQuality.onTimePoints) > 0 || (!forDrivers && Number(draft.timeQuality.approvalPoints) > 0)) : false;
    if (paysNothing) setSettings({ ...settings, error: settings.key === "volume" ? copy.errors.invalidTaskPoints : copy.errors.invalidStars });
    else setSettings(null);
  }
  /** What a criterion pays as the draft stands, in one line. */
  const settingsSummary = (key: ScoredCriterion) => {
    const number = (value: string) => decimal.format(Number(value) || 0);
    if (key === "target") return fill(copy.settings.target, { tasks: number(draft.target.tasks), points: number(draft.target.points) });
    if (key === "stars") return fill(copy.settings.star, { points: number(draft.stars.points) });
    if (key === "timeQuality") return [fill(copy.settings.onTime, { points: number(draft.timeQuality.onTimePoints) }), ...(forDrivers ? [] : [fill(copy.settings.approval, { points: number(draft.timeQuality.approvalPoints) })])].join(" · ");
    const paid = [
      ...Object.entries(draft.taskPoints.types).filter(([, points]) => Number(points) > 0).map(([type, points]) => `${typeName(type)} = ${number(points)}`),
      ...(Number(draft.taskPoints.other) > 0 ? [`${forDrivers ? copy.taskPointsTrips : copy.taskPointsOther} = ${number(draft.taskPoints.other)}`] : []),
    ];
    if (paid.length === 0) return copy.settings.noPoints;
    return [
      ...paid,
      ...(Number(draft.volume.hardShare) < 100 ? [fill(copy.settings.harder, { from: number(draft.volume.hardFrom), share: number(draft.volume.hardShare) })] : []),
      ...(!forDrivers && draft.volume.followupPoints ? [fill(copy.settings.followup, { points: number(draft.volume.followupMax) })] : []),
    ].join(" · ");
  };
  // The points table lists the types counted in evaluations («بتقييم»), plus any type the evaluation already gave points.
  const tableTypes = (types ?? []).filter((type) => type.evaluated || draft.taskPoints.types[type.key] !== undefined);
  /** What a type's value means, live: "each task = 2 points · 10 tasks = 20 points". */
  const typePointsHint = (raw: string) => {
    const value = Number(raw);
    const each = raw.trim() !== "" && Number.isFinite(value) && value >= 0 ? value : 0;
    return each === 0 ? copy.typePointsNone : fill(copy.typePointsHint, { points: decimal.format(each), ten: decimal.format(Math.round(each * 1000) / 100) });
  };
  /** What a star's value means, live: a task given 8 stars (1 point a star until a value is typed). */
  const starsExample = (raw: string) => {
    const each = Number(raw) > 0 ? Number(raw) : 1;
    return fill(copy.starsExample, { points: decimal.format(each), total: decimal.format(Math.round(each * 800) / 100) });
  };
  const setTypePoints = (key: string, value: string) => setDraft((state) => ({ ...state, taskPoints: { ...state.taskPoints, types: { ...state.taskPoints.types, [key]: value } } }));

  /** The fields of a criterion's settings window. */
  const settingsFields = (key: ScoredCriterion) => {
    if (key === "volume") return (
      <>
        {/* What each task pays comes first, inside the criterion it belongs to (user request 2026-12-27). */}
        <div className="branch-evaluation-group" role="group" aria-labelledby="branch-evaluation-task-points">
          <strong id="branch-evaluation-task-points" className="field-label">{copy.taskPointsTitle}</strong>
          <p className="evaluation-card-hint">{copy.taskPointsHint}</p>
          {tableTypes.length === 0 && !forDrivers ? <p className="notice tone-warning">{copy.taskPointsNoTypes}</p> : (
            <div className="branch-evaluation-row">
              {tableTypes.map((type) => (
                <label key={type.key} className="field">
                  <span className="field-label">{typeName(type.key)}</span>
                  <InputWithUnit unit={copy.pointsUnit}>
                    <input className="input" type="number" inputMode="decimal" min={0} max={POINTS_MAX} step={0.01} placeholder="0"
                      value={draft.taskPoints.types[type.key] ?? ""} onChange={(event) => setTypePoints(type.key, event.target.value)} />
                  </InputWithUnit>
                  <small className="field-hint">{typePointsHint(draft.taskPoints.types[type.key] ?? "")}</small>
                </label>
              ))}
              {forDrivers || draft.taskPoints.other !== "" ? (
                <label className="field">
                  <span className="field-label">{forDrivers ? copy.taskPointsTrips : copy.taskPointsOther}</span>
                  <InputWithUnit unit={copy.pointsUnit}>
                    <input className="input" type="number" inputMode="decimal" min={0} max={POINTS_MAX} step={0.01} placeholder="0"
                      value={draft.taskPoints.other} onChange={(event) => set("taskPoints", { ...draft.taskPoints, other: event.target.value })} />
                  </InputWithUnit>
                  <small className="field-hint">{typePointsHint(draft.taskPoints.other)}</small>
                </label>
              ) : null}
            </div>
          )}
        </div>
        <div className="branch-evaluation-row">
          {numberField(copy.hardFrom, copy.pointsUnit, draft.volume.hardFrom, (value) => patch("volume", { hardFrom: value }), { min: 1, max: HARD_FROM_MAX, step: 1 })}
          {numberField(copy.hardShare, "%", draft.volume.hardShare, (value) => patch("volume", { hardShare: value }), { min: 1, max: 100, step: 0.01 }, copy.hardShareHint)}
        </div>
        {forDrivers ? null : <label className="branch-evaluation-toggle">
          <input type="checkbox" checked={draft.volume.followupPoints} onChange={(event) => patch("volume", { followupPoints: event.target.checked })} />
          <span>
            <strong>{copy.followupPoints}</strong>
            <small>{copy.followupPointsHint}</small>
          </span>
        </label>}
        {!forDrivers && draft.volume.followupPoints ? (
          <div className="branch-evaluation-row">
            {numberField(copy.followupMax, copy.pointsUnit, draft.volume.followupMax, (value) => patch("volume", { followupMax: value }), { min: 0.01, max: POINTS_MAX, step: 0.01 }, copy.followupMaxHint)}
          </div>
        ) : null}
      </>
    );
    if (key === "target") return (
      <div className="branch-evaluation-row">
        {numberField(copy.targetTasks, copy.volumeUnit, draft.target.tasks, (value) => patch("target", { tasks: value }), { min: 1, max: DAILY_COUNT_MAX, step: 1 })}
        {numberField(copy.targetPoints, copy.pointsUnit, draft.target.points, (value) => patch("target", { points: value }), POINTS_FIELD, copy.targetExample)}
      </div>
    );
    if (key === "stars") return (
      <div className="branch-evaluation-row">
        {numberField(copy.starPoints, copy.pointsUnit, draft.stars.points, (value) => patch("stars", { points: value }), POINTS_FIELD, starsExample(draft.stars.points))}
      </div>
    );
    return (
      <div className="branch-evaluation-row">
        {numberField(copy.onTimeStars, copy.pointsUnit, draft.timeQuality.onTimePoints, (value) => patch("timeQuality", { onTimePoints: value }), { min: 0, max: POINTS_MAX, step: 0.01 }, copy.onTimeExample)}
        {forDrivers ? null : numberField(copy.approvalStars, copy.pointsUnit, draft.timeQuality.approvalPoints, (value) => patch("timeQuality", { approvalPoints: value }), { min: 0, max: POINTS_MAX, step: 0.01 }, copy.approvalExample)}
      </div>
    );
  };

  const results = viewing?.results ?? null;
  const shownParts = viewing ? enabledCriteria(viewing.evaluation) : [];
  const rate = (value: number | null) => (value === null ? "—" : percent.format(value));
  const showDaily = viewing?.evaluation.criteria.volume.enabled ?? false;
  const showStars = viewing?.evaluation.criteria.stars.enabled ?? false;
  const showTarget = viewing?.evaluation.criteria.target.enabled ?? false;
  const ratingText = (value: number) => fill(copy.results.ratingValue, { value: decimal.format(value), max: format.number(STAR_SCALE) });
  const earnedText = (score: { earned: number }) => decimal.format(score.earned);
  const targetText = (facts: { targetDays: number | null; workedDays: number }) => facts.targetDays === null ? "—" : fill(copy.results.targetDaysValue, { days: format.number(facts.targetDays), worked: format.number(facts.workedDays) });
  const daily = (value: number | null) => (value === null ? "—" : decimal.format(value));
  // Daily points history (user request 2026-12-19): every Worker with tasks in the period, one at a time.
  const historyChoices = !viewing || !showDaily || results === null ? [] : viewing.evaluation.scope !== "branches"
    ? viewing.workers.filter((worker) => worker.score.days.length > 0).map((worker) => ({ id: worker.id, label: worker.branchName ? `${worker.name} · ${tx(worker.branchName)}` : worker.name, days: worker.score.days, score: worker.score }))
    : results.flatMap((row) => row.workers.filter((worker) => worker.score.days.length > 0).map((worker) => ({ id: worker.id, label: `${worker.name} · ${tx(row.branchName)}`, days: worker.score.days, score: worker.score })));
  const history = historyChoices.find((choice) => choice.id === viewing?.historyWorker) ?? historyChoices[0] ?? null;
  const historyByMonth = viewing !== null && historyUnitOf(viewing.evaluation.period) === "month";
  const dayLabel = (day: string) => (historyByMonth
    ? new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: SAUDI_TIME_ZONE }).format(new Date(`${day}-01T12:00:00+03:00`))
    : format.date(`${day}T12:00:00+03:00`));

  return (
    <>
      <SectionToolbar description={copy.description} action={loaded ? (
        <button className="btn primary" type="button" onClick={() => openForm({ mode: "new" })} disabled={pending}><PlusIcon />{copy.add}</button>
      ) : null} />
      {error && !editing ? <p className="notice tone-danger" role="alert">{error}</p> : null}
      {!loaded ? <p className="notice tone-warning" role="status">{copy.loadError}</p> : null}
      {loaded && list.length === 0 ? <p className="empty-state centered">{copy.empty}</p> : null}
      {list.length > 0 ? (
        <RecordGrid label={copy.title}>
          {list.map((evaluation) => (
            <RecordTile
              key={evaluation.id}
              icon={<StarIcon />}
              title={tx(evaluation.name)}
              muted={!evaluation.active}
              badges={<span className={`status sm no-dot ${evaluation.active ? "tone-success" : "tone-warning"}`}>{evaluation.active ? copy.card.active : copy.card.paused}</span>}
              meta={[
                { key: "branch", icon: MetaIcons.branch, text: scopeSummary(evaluation) },
                { key: "period", icon: MetaIcons.period, text: periodSummary(evaluation) },
              ]}
              footer={<>
                <div className="evaluation-card-tags">
                  {enabledCriteria(evaluation).map((key) => (
                    <span key={key} className="status sm tone-brand no-dot">{copy.criteria[key].label}</span>
                  ))}
                </div>
                {criteriaSummary(evaluation).length > 0 ? (
                  <ul className="branch-evaluation-summary">
                    {criteriaSummary(evaluation).map((line) => <li key={line}>{line}</li>)}
                  </ul>
                ) : null}
              </>}
              actions={<>
                <button className="btn sm primary" type="button" onClick={() => loadResults(evaluation, null)} disabled={pending}>{copy.card.results}</button>
                <button className="btn sm secondary" type="button" onClick={() => openForm({ mode: "edit", id: evaluation.id })} disabled={pending}><EditIcon />{copy.card.edit}</button>
                <button className="btn sm secondary" type="button" onClick={() => void toggleActive(evaluation)} disabled={pending}>{evaluation.active ? copy.card.pause : copy.card.resume}</button>
                <button className="btn sm danger" type="button" onClick={() => void remove(evaluation)} disabled={pending}><TrashIcon />{copy.card.delete}</button>
              </>}
            />
          ))}
        </RecordGrid>
      ) : null}
      <FleetModal open={editing !== null} onClose={() => setEditing(null)} titleId="branch-evaluation-form-title"
        title={current ? fill(copy.form.editTitle, { name: tx(current.name) }) : copy.form.newTitle} description={copy.form.hint}
        wide busy={pending} icon={current ? <EditIcon /> : <ClipboardIcon />} className="evaluation-card-dialog">
        {editing ? (
          <form className="evaluation-card-form" onSubmit={submitEvaluation} aria-labelledby="branch-evaluation-form-title" {...evaluationTabs.formProps}>
            <div>
            <ModalTabs
              idPrefix="branch-evaluation"
              label={copy.form.newTitle}
              tabs={[{ id: "general", label: copy.form.generalTab, icon: <ClipboardIcon /> }, { id: "criteria", label: copy.fields.criteria, icon: <StarIcon /> }]}
              active={evaluationTabs.tab}
              onSelect={evaluationTabs.setTab}
            />
            <ModalTabPanel idPrefix="branch-evaluation" tab="general" active={evaluationTabs.tab === "general"}>
            <FormSection columns={2} disabled={pending}>
              <label className="field">
                <span className="field-label">{copy.fields.name}</span>
                <input className="input" required minLength={2} maxLength={EVALUATION_NAME_MAX} value={draft.name} onChange={(event) => set("name", event.target.value)} autoComplete="off" autoFocus />
              </label>
              <label className="field">
                <span className="field-label">{copy.fields.scope}</span>
                <select className="select" value={draft.scope} onChange={(event) => { set("workerIds", []); set("scope", event.target.value as EvaluationScope); }}>
                  {EVALUATION_SCOPES.map((scope) => <option key={scope} value={scope}>{copy.scopes[scope]}</option>)}
                </select>
              </label>
              <div className="field span-all">
                <span className="field-label" id={scopeLabelId}>{draft.scope === "branches" ? copy.fields.branch : forDrivers ? copy.fields.drivers : copy.fields.workers}</span>
                {draft.scope !== "branches" ? (
                  <MultiSelect
                    key={draft.scope}
                    labelledBy={scopeLabelId}
                    choices={workers === null ? null : workerChoices}
                    chosen={draft.workerIds}
                    onChange={(ids) => set("workerIds", ids)}
                    max={EVALUATION_WORKERS_MAX}
                    placeholder={forDrivers ? copy.fields.driversPlaceholder : copy.fields.workersPlaceholder}
                    emptyText={workers === null ? copy.fields.workersLoadError : forDrivers ? copy.fields.noDrivers : copy.fields.noWorkers}
                    removeLabel={(name) => fill(copy.fields.remove, { name })}
                    searchLabel={copy.fields.search}
                    noMatches={copy.fields.noMatches}
                    disabled={pending}
                  />
                ) : (
                  <MultiSelect
                    key="branches"
                    labelledBy={scopeLabelId}
                    choices={branchChoices}
                    chosen={draft.branchIds}
                    onChange={(ids) => set("branchIds", ids)}
                    max={EVALUATION_BRANCHES_MAX}
                    placeholder={copy.fields.allBranches}
                    emptyText={copy.fields.allBranches}
                    removeLabel={(name) => fill(copy.fields.remove, { name })}
                    searchLabel={branchChoices.length > 8 ? copy.fields.search : undefined}
                    noMatches={copy.fields.noMatches}
                    disabled={pending}
                  />
                )}
                <small className="field-hint">{draft.scope !== "branches"
                  ? fill(forDrivers ? copy.fields.driversChosen : copy.fields.workersChosen, { count: format.number(draft.workerIds.length) })
                  : draft.branchIds.length === 0 ? copy.fields.allBranchesHint : fill(copy.fields.branchesChosen, { count: format.number(draft.branchIds.length) })}</small>
              </div>
              {/* Every row full (user request 2026-12-19, symmetry): name | scope, the picker, the period, then From | To. */}
              <label className="field span-all">
                <span className="field-label">{copy.fields.period}</span>
                <select className="select" value={draft.period} onChange={(event) => set("period", event.target.value as EvaluationPeriod)}>
                  {EVALUATION_PERIODS.map((period) => <option key={period} value={period}>{copy.periods[period]}</option>)}
                </select>
                {draft.period === "year" ? <small className="field-hint">{copy.fields.yearHint}</small> : null}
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
            </FormSection>
            </ModalTabPanel>
            <ModalTabPanel idPrefix="branch-evaluation" tab="criteria" active={evaluationTabs.tab === "criteria"}>

            <div className="branch-evaluation-criteria" role="group" aria-labelledby="branch-evaluation-criteria-title">
              <div>
                <strong id="branch-evaluation-criteria-title" className="field-label">{copy.fields.criteria}</strong>
                <p className="evaluation-card-hint">{copy.fields.criteriaHint}</p>
                <div className="notice tone-brand branch-evaluation-rule"><strong>{copy.fields.ratingRule}</strong><span>{copy.fields.ratingExample}</span></div>
              </div>
              {/* Nobody reviews a Driver's work, so what needs a review is not offered. */}
              {SCORED_CRITERIA.filter((key) => key !== "stars" || !forDrivers).map(criterion)}
            </div>
            </ModalTabPanel>
            </div>
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              {/* Distinct keys: otherwise React turns the Next button into Save during its own click, and that click saves the form. */}
              {evaluationTabs.tab === "general" ? (
                <button key="next" className="btn primary" type="button" onClick={continueToCriteria} disabled={pending}><NextIcon />{copy.form.next}</button>
              ) : (
                <button key="submit" className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.form.saving : copy.form.save}</button>
              )}
              <button className="btn secondary" type="button" onClick={() => setEditing(null)} disabled={pending}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>
      {/* Beside the form's window, not inside it: a form cannot hold another. */}
      <FleetModal open={settings !== null} onClose={cancelSettings} titleId="branch-evaluation-settings-title"
        title={settings ? copy.criteria[settings.key].label : ""} description={settings ? copy.criteria[settings.key].hint : undefined} icon={<StarIcon />} className="evaluation-card-dialog">
        {settings ? (
          <form className="evaluation-card-form branch-evaluation-settings" onSubmit={applySettings} aria-labelledby="branch-evaluation-settings-title">
            {settingsFields(settings.key)}
            {settings.error ? <p className="notice tone-danger" role="alert">{settings.error}</p> : null}
            <ModalActions>
              <button className="btn primary" type="submit"><CheckIcon />{copy.settings.done}</button>
              <button className="btn secondary" type="button" onClick={cancelSettings}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </form>
        ) : null}
      </FleetModal>
      <FleetModal open={viewing !== null} onClose={() => setViewing(null)} titleId="branch-evaluation-results-title"
        title={viewing ? fill(copy.results.title, { name: tx(viewing.evaluation.name) }) : ""} wide busy={false} icon={<StarIcon />} className="evaluation-card-dialog branch-evaluation-results">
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
            <p className="evaluation-card-hint">
              {viewing.evaluation.scope === "drivers" ? copy.results.driversNote : viewing.evaluation.scope === "workers" ? copy.results.workersNote : fill(copy.results.aggregateNote, { aggregate: copy.aggregates.per_worker })}
              {viewing.evaluation.scope === "branches" && showDaily ? ` ${copy.results.pointsBranchNote}` : null}
              {` ${copy.results.ratingNote}`}
            </p>
            {viewing.error ? <p className="notice tone-danger" role="alert">{viewing.error}</p> : null}
            {loadingResults || (results === null && !viewing.error) ? <p className="notice" role="status">{copy.results.loading}</p> : null}
            {!loadingResults && results !== null && viewing.evaluation.scope === "branches" && results.length === 0 ? <p className="empty-state centered">{copy.results.empty}</p> : null}
            {!loadingResults && results !== null && viewing.evaluation.scope !== "branches" ? (viewing.workers.length === 0 ? <p className="empty-state centered">{copy.results.emptyWorkers}</p> : (
              <div className="branch-evaluation-table-wrap">
                <table className="branch-evaluation-table">
                  <thead>
                    <tr>
                      <th scope="col">{copy.results.rank}</th>
                      <th scope="col">{viewing.evaluation.scope === "drivers" ? copy.results.driver : copy.results.worker}</th>
                      <th scope="col">{copy.results.branch}</th>
                      <th scope="col">{copy.results.total}</th><th scope="col">{copy.results.earned}</th>
                      {shownParts.map((key) => <th key={key} scope="col">{copy.criteria[key].label}</th>)}{showTarget ? <th scope="col">{copy.results.targetDays}</th> : null}
                      <th scope="col">{copy.results.finished}</th>
                      <th scope="col">{copy.results.approved}</th>
                      {showDaily ? <><th scope="col">{copy.results.points}</th><th scope="col">{copy.results.dailyAverage}</th></> : null}
                      <th scope="col">{copy.results.rating}</th>{showStars ? <th scope="col">{copy.results.averageStars}</th> : null}
                      <th scope="col">{copy.results.onTime}</th>
                      <th scope="col">{copy.results.approval}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewing.workers.map((worker) => (
                      <tr key={worker.id}>
                        <td>{worker.rank === null ? copy.results.noRank : format.number(worker.rank)}</td>
                        <th scope="row">{worker.name}</th>
                        <td>{tx(worker.branchName) ?? copy.fields.noBranch}</td>
                        <td><strong>{ratingText(worker.score.total)}</strong>{penaltyNote(worker.penalty)}</td>
                        <td>{earnedText(worker.score)}</td>
                        {shownParts.map((key) => <td key={key}>{decimal.format(worker.score.parts[key] ?? 0)}</td>)}{showTarget ? <td>{targetText(worker.score.facts)}</td> : null}
                        <td>{format.number(worker.score.facts.finished)}</td>
                        <td>{format.number(worker.score.facts.approved)}</td>
                        {showDaily ? <><td>{daily(worker.score.facts.points)}</td><td>{daily(worker.score.facts.dailyAverage)}</td></> : null}
                        <td>{worker.score.facts.averageRating === null ? "—" : decimal.format(worker.score.facts.averageRating)}</td>{showStars ? <td>{worker.score.facts.averageStars === null ? "—" : decimal.format(worker.score.facts.averageStars)}</td> : null}
                        <td>{rate(worker.score.facts.onTimeRate)}</td>
                        <td>{rate(worker.score.facts.approvalRate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )) : null}
            {!loadingResults && results !== null && results.length > 0 ? (
              <div className="branch-evaluation-table-wrap">
                <table className="branch-evaluation-table">
                  <thead>
                    <tr>
                      <th scope="col">{copy.results.rank}</th>
                      <th scope="col">{copy.results.branch}</th>
                      <th scope="col">{copy.results.total}</th><th scope="col">{copy.results.earned}</th>
                      {shownParts.map((key) => <th key={key} scope="col">{copy.criteria[key].label}</th>)}{showTarget ? <th scope="col">{copy.results.targetDays}</th> : null}
                      <th scope="col">{copy.results.approved}</th>
                      {showDaily ? <><th scope="col">{copy.results.points}</th><th scope="col">{copy.results.dailyAverage}</th></> : null}
                      <th scope="col">{copy.results.rating}</th>{showStars ? <th scope="col">{copy.results.averageStars}</th> : null}
                      <th scope="col">{copy.results.onTime}</th>
                      <th scope="col">{copy.results.approval}</th>
                      <th scope="col">{copy.results.activeWorkers}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((row) => (
                      <tr key={row.branchId}>
                        <td>{row.rank === null ? copy.results.noRank : format.number(row.rank)}</td>
                        <th scope="row">{tx(row.branchName)}</th>
                        <td><strong>{ratingText(row.score.total)}</strong></td>
                        <td>{earnedText(row.score)}</td>
                        {shownParts.map((key) => <td key={key}>{decimal.format(row.score.parts[key] ?? 0)}</td>)}{showTarget ? <td>{targetText(row.score.facts)}</td> : null}
                        <td>{format.number(row.score.facts.approved)}</td>
                        {showDaily ? <><td>{daily(row.score.facts.points)}</td><td>{daily(row.score.facts.dailyAverage)}</td></> : null}
                        <td>{row.score.facts.averageRating === null ? "—" : decimal.format(row.score.facts.averageRating)}</td>{showStars ? <td>{row.score.facts.averageStars === null ? "—" : decimal.format(row.score.facts.averageStars)}</td> : null}
                        <td>{rate(row.score.facts.onTimeRate)}</td>
                        <td>{rate(row.score.facts.approvalRate)}</td>
                        <td>{format.number(row.activeWorkers)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {!loadingResults && history ? (
              <section className="branch-evaluation-history" aria-labelledby="branch-evaluation-history-title">
                <div className="evaluation-settings">
                  <strong id="branch-evaluation-history-title" className="field-label">{historyByMonth ? copy.results.monthHistoryTitle : copy.results.historyTitle}</strong>
                  <label className="field">
                    <span className="field-label">{copy.results.worker}</span>
                    <select className="select" value={history.id} onChange={(event) => setViewing((state) => state && { ...state, historyWorker: event.target.value })}>
                      {historyChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                    </select>
                  </label>
                </div>
                <p className="evaluation-card-hint">{fill(copy.results.historySummary, { points: daily(history.score.facts.points) })}</p>
                <div className="branch-evaluation-table-wrap">
                  <table className="branch-evaluation-table">
                    <thead>
                      <tr>
                        <th scope="col">{historyByMonth ? copy.results.month : copy.results.day}</th>
                        <th scope="col">{copy.results.approved}</th>
                        {viewing.evaluation.criteria.volume.followupPoints ? <th scope="col">{copy.results.dayFollowup}</th> : null}
                        <th scope="col">{historyByMonth ? copy.results.monthPoints : copy.results.dayPoints}</th>
                        <th scope="col">{copy.results.cumulative}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {history.days.map((day) => (
                        <tr key={day.day}>
                          <th scope="row">{dayLabel(day.day)}</th>
                          <td>{format.number(day.approved)}</td>
                          {viewing.evaluation.criteria.volume.followupPoints ? <td>{day.followup === null ? "—" : format.number(day.followup)}</td> : null}
                          <td>{decimal.format(day.points)}</td>
                          <td>{decimal.format(day.cumulative)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
            {/* Every branch's Workers are rated against its best one, whatever the criteria (user decision 2026-12-27). */}
            {!loadingResults && results !== null ? results.map((row) => (
              <details key={row.branchId} className="branch-evaluation-workers" open={results.length === 1}>
                <summary>{fill(copy.results.workersTitle, { branch: tx(row.branchName) })}</summary>
                {row.workers.length === 0 ? <p className="evaluation-card-hint">{copy.results.noWorkers}</p> : (
                  <div className="branch-evaluation-table-wrap">
                    <table className="branch-evaluation-table">
                      <thead>
                        <tr>
                          <th scope="col">{copy.results.rank}</th>
                          <th scope="col">{copy.results.worker}</th>
                          <th scope="col">{copy.results.total}</th><th scope="col">{copy.results.earned}</th>
                          {shownParts.map((key) => <th key={key} scope="col">{copy.criteria[key].label}</th>)}{showTarget ? <th scope="col">{copy.results.targetDays}</th> : null}
                          <th scope="col">{copy.results.finished}</th>
                          <th scope="col">{copy.results.approved}</th>
                          {showDaily ? <><th scope="col">{copy.results.points}</th><th scope="col">{copy.results.dailyAverage}</th></> : null}
                          <th scope="col">{copy.results.rating}</th>{showStars ? <th scope="col">{copy.results.averageStars}</th> : null}
                        </tr>
                      </thead>
                      <tbody>
                        {row.workers.map((worker) => (
                          <tr key={worker.id}>
                            <td>{worker.rank === null ? copy.results.noRank : format.number(worker.rank)}</td>
                            <th scope="row">{worker.name}</th>
                            <td><strong>{ratingText(worker.score.total)}</strong>{penaltyNote(worker.penalty)}</td>
                            <td>{earnedText(worker.score)}</td>
                            {shownParts.map((key) => <td key={key}>{decimal.format(worker.score.parts[key] ?? 0)}</td>)}{showTarget ? <td>{targetText(worker.score.facts)}</td> : null}
                            <td>{format.number(worker.score.facts.finished)}</td>
                            <td>{format.number(worker.score.facts.approved)}</td>
                            {showDaily ? <><td>{daily(worker.score.facts.points)}</td><td>{daily(worker.score.facts.dailyAverage)}</td></> : null}
                            <td>{worker.score.facts.averageRating === null ? "—" : decimal.format(worker.score.facts.averageRating)}</td>{showStars ? <td>{worker.score.facts.averageStars === null ? "—" : decimal.format(worker.score.facts.averageStars)}</td> : null}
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
    </>
  );
}
