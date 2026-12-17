"use client";

import { useMemo, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FleetModal, ModalActions, ModalTabPanel, ModalTabs } from "@/components/fleet/modal";
import { CancelIcon, NextIcon, SendIcon } from "@/components/fleet/modal-icons";
import { fill, formatters, toLocalInput } from "@/components/fleet/format";
import { isTaskLate } from "@/features/notifications/alerts";
import { advanceMyTask, assignTask } from "@/features/assignments/actions";
import { canAdvance, countByStatus, DESCRIPTION_MAX, sortAssignments, ASSIGNMENT_STATUSES, type AssignedTask, type AssignmentError, type AssignmentStatus } from "@/features/assignments/model";
import type { BranchTeamMember } from "@/features/assignments/server";
import { taskTypeName, type TaskTypeOption } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DASHBOARD_PAGE_SIZE, LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { useFocusTarget } from "@/components/layout/focus-target";
import { refreshNavBadges } from "@/components/layout/nav-badges";

export const STATUS_TONE: Record<AssignmentStatus, string> = { new: "tone-info", in_progress: "tone-warning", completed: "tone-success" };

function typeLabel(task: AssignedTask, locale: Locale, messages: Messages): string {
  return task.taskType ? taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes) : messages.assignments.noType;
}

/** The vehicle and card a task is about, for its meta line. */
function vehicleLine(task: AssignedTask, messages: Messages): string | null {
  const copy = messages.assignments.mine;
  const parts = [task.plate ? fill(copy.vehicle, { plate: task.plate }) : null, task.cardNumber !== null ? fill(copy.card, { number: String(task.cardNumber) }) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The due date, for its meta line; null when the task has none or is completed. */
function dueLine(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string | null {
  return task.dueAt && task.status !== "completed" ? fill(messages.assignments.dueAt, { time: format.dateTime(task.dueAt) }) : null;
}

/** "Overdue" next to a late task's status; `now` is the time the list was shown. */
function LateBadge({ task, now, messages }: Readonly<{ task: AssignedTask; now: number; messages: Messages }>) {
  return isTaskLate(task, now) ? <span className="status sm tone-danger">{messages.assignments.overdue}</span> : null;
}

/** The latest step of a task, for its meta line. */
function timeline(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string {
  const copy = messages.assignments;
  if (task.completedAt) return fill(copy.completedAt, { time: format.dateTime(task.completedAt) });
  if (task.startedAt) return fill(copy.startedAt, { time: format.dateTime(task.startedAt) });
  return fill(copy.assignedAt, { time: format.dateTime(task.createdAt) });
}

/**
 * إسناد مهمة (Admin, branch page, opened from the team panel's header): the
 * responsible person and the optional backup are chosen from the branch team
 * members who can receive tasks; type is optional, description required.
 */
export function AssignTaskDialog({ open, branchId, team, vehicles = [], taskTypes, locale, messages, onClose, onAssigned }: Readonly<{
  open: boolean;
  branchId: string;
  team: readonly BranchTeamMember[];
  /** The branch's vehicles: offered (optional) when the responsible person is a Driver. */
  vehicles?: readonly { id: string; plate: string; description: string | null }[];
  taskTypes: readonly TaskTypeOption[] | null;
  locale: Locale;
  messages: Messages;
  onClose: () => void;
  onAssigned: (name: string) => void;
}>) {
  const copy = messages.assignments;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AssignmentError | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [backupId, setBackupId] = useState("");
  const [taskType, setTaskType] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const eligible = team.filter((person) => person.role !== null);
  const forDriver = eligible.find((person) => person.id === assigneeId)?.role === "driver";
  const option = (person: BranchTeamMember) => `${person.name}${person.role ? ` · ${copy.roles[person.role]}` : ""}`;

  function reset() {
    setError(null);
    setStep(1);
    setDescription("");
    setAssigneeId("");
    setBackupId("");
    setTaskType("");
    setVehicleId("");
    setDueAt("");
  }

  function close() {
    if (busy) return;
    reset();
    onClose();
  }

  function continueToDetails() {
    if (!eligible.some((person) => person.id === assigneeId)) {
      setError("invalidAssignee");
      return;
    }
    setError(null);
    setStep(2);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const assignee = eligible.find((person) => person.id === assigneeId);
    if (!assignee) {
      setError("invalidAssignee");
      return;
    }
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const result = await assignTask({ branchId, assigneeId, backupId, taskType: data.get("taskType"), description, vehicleId: forDriver ? vehicleId : "", dueAt });
      if (result.ok) {
        reset();
        onAssigned(assignee.name);
      } else {
        setError(result.error);
      }
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <FleetModal
      open={open}
      onClose={close}
      titleId="assign-task-title"
      title={copy.form.title}
      description={copy.form.hint}
      busy={busy}
      icon={<ClipboardIcon />}
      className="assign-task-modal"
    >
      {open ? (
        <form className="assign-task-form" onSubmit={submit} aria-busy={busy || undefined}>
          <fieldset className="fleet-fieldset" disabled={busy}>
            <div className="assign-task-body">
              <div>
              <ModalTabs
                idPrefix="assign"
                label={copy.form.title}
                tabs={[
                  { id: "people", label: copy.form.peopleSection, icon: <PeopleIcon /> },
                  { id: "details", label: copy.form.detailsSection, icon: <ListIcon />, disabled: step === 1 },
                ]}
                active={step === 1 ? "people" : "details"}
                onSelect={(id) => { setError(null); setStep(id === "people" ? 1 : 2); }}
              />
              <ModalTabPanel idPrefix="assign" tab="people" active={step === 1}>
              {step === 1 ? <>
                  <label className="field">
                    <span className="field-label">{copy.form.responsible} <span className="required">*</span></span>
                    <span className="assign-select">
                      <UserIcon />
                      <select
                        className="select"
                        name="assigneeId"
                        required
                        value={assigneeId}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setAssigneeId(value);
                          if (backupId === value) setBackupId("");
                        }}
                        aria-invalid={error === "invalidAssignee" || error === "notTeamMember" || undefined}
                      >
                        <option value="" disabled>{copy.form.chooseResponsible}</option>
                        {eligible.map((person) => <option key={person.id} value={person.id}>{option(person)}</option>)}
                      </select>
                    </span>
                  </label>
                  <label className="field">
                    <span className="field-label">{copy.form.backup}</span>
                    <span className="assign-select">
                      <SwapUserIcon />
                      <select className="select" name="backupId" value={backupId} onChange={(event) => setBackupId(event.currentTarget.value)} title={copy.form.backupHint} aria-describedby="assign-backup-hint" aria-invalid={error === "invalidBackup" || undefined}>
                        <option value="">{copy.form.backupNone}</option>
                        {eligible.filter((person) => person.id !== assigneeId).map((person) => <option key={person.id} value={person.id}>{option(person)}</option>)}
                      </select>
                    </span>
                    <small id="assign-backup-hint" className="field-hint">{copy.form.backupHint}</small>
                  </label>
              </> : null}
              </ModalTabPanel>
              <ModalTabPanel idPrefix="assign" tab="details" active={step === 2}>
              {step === 2 ? <>
                  <label className="field">
                    <span className="field-label">{copy.form.type}</span>
                    <span className="assign-select">
                      <TagIcon />
                      <select className="select" name="taskType" value={taskType} onChange={(event) => setTaskType(event.currentTarget.value)} aria-invalid={error === "invalidTaskType" || undefined}>
                        <option value="">{copy.form.typeNone}</option>
                        {(taskTypes ?? []).map((choice) => (
                          <option key={choice.key} value={choice.key}>{taskTypeName(choice.key, choice.names, locale, messages.monitor.taskTypes)}</option>
                        ))}
                      </select>
                    </span>
                  </label>
                  {forDriver ? (
                    <label className="field">
                      <span className="field-label">{copy.form.vehicle}</span>
                      <span className="assign-select">
                        <CarIcon />
                        <select className="select" name="vehicleId" value={vehicleId} onChange={(event) => setVehicleId(event.currentTarget.value)} aria-describedby="assign-vehicle-hint" aria-invalid={error === "invalidVehicle" || undefined}>
                          <option value="">{copy.form.vehicleNone}</option>
                          {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}{vehicle.description ? ` · ${vehicle.description}` : ""}</option>)}
                        </select>
                      </span>
                      <small id="assign-vehicle-hint" className="field-hint">{copy.form.vehicleHint}</small>
                    </label>
                  ) : null}
                  <label className="field">
                    <span className="field-label">{copy.form.dueAt}</span>
                    <input
                      className="input"
                      name="dueAt"
                      type="datetime-local"
                      value={dueAt}
                      min={toLocalInput(new Date().toISOString())}
                      onChange={(event) => setDueAt(event.currentTarget.value)}
                      aria-describedby="assign-due-hint"
                      aria-invalid={error === "invalidDueDate" || undefined}
                    />
                    <small id="assign-due-hint" className="field-hint">{copy.form.dueHint}</small>
                  </label>
                  <label className="field">
                    <span className="field-label">{copy.form.description} <span className="required">*</span></span>
                    <textarea
                      className="textarea"
                      name="description"
                      rows={4}
                      required
                      minLength={2}
                      maxLength={DESCRIPTION_MAX}
                      placeholder={copy.form.descriptionPlaceholder}
                      value={description}
                      onChange={(event) => setDescription(event.currentTarget.value)}
                      aria-invalid={error === "invalidDescription" || undefined}
                    />
                    <small className="assign-task-count"><DocIcon />{fill(copy.form.descriptionCount, { count: String(description.length), max: String(DESCRIPTION_MAX) })}</small>
                  </label>
              </> : null}
              </ModalTabPanel>
              </div>
              {error ? <p className="notice tone-danger" role="alert">{copy.errors[error]}</p> : null}
            </div>
            <ModalActions>
              {step === 1 ? (
                <button className="btn primary" type="button" onClick={continueToDetails}><NextIcon />{copy.form.continue}</button>
              ) : (
                <button className="btn primary" type="submit" aria-busy={busy || undefined}><SendIcon />{busy ? copy.form.submitting : copy.form.submit}</button>
              )}
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
  );
}

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
function PeopleIcon() { return <svg {...svg}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><circle cx="17" cy="9" r="2.5" /><path d="M16 14.2a5 5 0 0 1 5.5 5.8" /></svg>; }
function UserIcon() { return <svg {...svg}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>; }
function SwapUserIcon() { return <svg {...svg}><circle cx="15" cy="8" r="3.5" /><path d="M9 20a6 6 0 0 1 12 0" /><path d="M2 8h6m-2-2 2 2-2 2M8 14H2m2-2-2 2 2 2" /></svg>; }
function ListIcon() { return <svg {...svg}><path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" /></svg>; }
function TagIcon() { return <svg {...svg}><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z" /><circle cx="8" cy="8" r="1.5" /></svg>; }
function DocIcon() { return <svg {...svg}><path d="M6 3h8l4 4v14H6z" /><path d="M14 3v4h4M9 12h6M9 16h6" /></svg>; }
function CarIcon() { return <svg {...svg}><path d="M3 13l2-6h14l2 6v5h-3M3 13v5h3M3 13h18" /><circle cx="7.5" cy="18" r="1.5" /><circle cx="16.5" cy="18" r="1.5" /></svg>; }

/** Counts per status, as small badges. */
function StatusCounts({ tasks, messages }: Readonly<{ tasks: readonly AssignedTask[]; messages: Messages }>) {
  const counts = countByStatus(tasks);
  return (
    <span className="assignment-counts">
      {ASSIGNMENT_STATUSES.map((status) => (
        <span key={status} className={`status sm ${STATUS_TONE[status]}`}>{messages.assignments.statuses[status]} · {counts[status]}</span>
      ))}
    </span>
  );
}

/** The branch's assigned tasks with their status (Admin). */
export function BranchAssignmentsList({ tasks, locale, messages }: Readonly<{ tasks: readonly AssignedTask[]; locale: Locale; messages: Messages }>) {
  const copy = messages.assignments;
  const format = formatters(locale);
  const [now] = useState(() => Date.now());
  const sorted = useMemo(() => sortAssignments(tasks), [tasks]);
  // A direct link (`?task=`, from a notification or alert) shows that task, scrolled to and highlighted.
  const focusId = useFocusTarget("task", sorted);
  const list = useLoadMore(sorted, DASHBOARD_PAGE_SIZE, null, focusId ? sorted.findIndex((task) => task.id === focusId) : -1);
  if (tasks.length === 0) return <div className="empty-state centered branch-detail-empty"><strong>{copy.branch.empty}</strong></div>;
  return (
    <>
      <div className="assignment-summary"><StatusCounts tasks={tasks} messages={messages} /></div>
      <ul className="branch-detail-list assignment-list" id="branch-assignments-list">
        {list.visible.map((task) => (
          <li key={task.id} data-focus={`task:${task.id}`} className={task.id === focusId ? "is-focused" : undefined}>
            <span className={`icon-tile ${STATUS_TONE[task.status]}`} aria-hidden="true"><ClipboardIcon /></span>
            <div>
              <strong className="assignment-description" dir="auto">{task.description}</strong>
              <small>{[typeLabel(task, locale, messages), fill(copy.branch.responsible, { name: task.assignee }), task.backup ? fill(copy.branch.backup, { name: task.backup }) : null, vehicleLine(task, messages)].filter(Boolean).join(" · ")}</small>
              <small>{[timeline(task, messages, format), dueLine(task, messages, format)].filter(Boolean).join(" · ")}</small>
            </div>
            <span className="assignment-actions">
              <LateBadge task={task} now={now} messages={messages} />
              <span className={`status sm ${STATUS_TONE[task.status]}`}>{copy.statuses[task.status]}</span>
            </span>
          </li>
        ))}
      </ul>
      {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} shown={format.number(list.visible.length)} total={format.number(list.total)} controls="branch-assignments-list" /> : null}
    </>
  );
}

/**
 * المهام المسندة إليّ (assignee dashboards): the person's tasks with Start /
 * Complete. The status the person saw is sent, so a task the other person
 * already moved is never moved twice; the page is refreshed either way.
 */
export function MyAssignmentsPanel({ tasks, userId, locale, messages, className, tripStartPath, activeTripTaskId = null }: Readonly<{
  tasks: readonly AssignedTask[] | null;
  userId: string;
  locale: Locale;
  messages: Messages;
  className?: string;
  /**
   * Driver (2026-12-10): a task with a vehicle is started by starting its trip,
   * so it shows "Start trip" (this path followed by the task id) instead of "Start".
   */
  tripStartPath?: string;
  /** Driver: the task the ongoing trip serves; it shows "Trip in progress" (link to My trips) instead of "Start trip". */
  activeTripTaskId?: string | null;
}>) {
  const copy = messages.assignments;
  const format = formatters(locale);
  const [now] = useState(() => Date.now());
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<AssignmentError | null>(null);
  const sorted = useMemo(() => (tasks ? sortAssignments(tasks) : []), [tasks]);
  // A direct link (`?task=`, from a notification or alert) shows that task, scrolled to and highlighted.
  const focusId = useFocusTarget("task", sorted);
  const list = useLoadMore(sorted, DASHBOARD_PAGE_SIZE, null, focusId ? sorted.findIndex((task) => task.id === focusId) : -1);

  function advance(task: AssignedTask) {
    setBusyId(task.id);
    setError(null);
    startTransition(async () => {
      const result = await advanceMyTask(task.id, task.status).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) setError(result.error);
      // Starting a task lowers the sidebar's "new tasks" badge.
      else refreshNavBadges();
      router.refresh();
      setBusyId(null);
    });
  }

  return (
    <section className={`panel assignment-panel dashboard-capped${className ? ` ${className}` : ""}`} aria-labelledby="my-assignments-title">
      <header className="panel-head">
        <div className="panel-title">
          <h2 id="my-assignments-title">{copy.mine.title}</h2>
          <p>{copy.mine.description}</p>
        </div>
      </header>
      {tasks && tasks.length > 0 ? <div className="assignment-summary"><StatusCounts tasks={tasks} messages={messages} /></div> : null}
      {error ? <p className="notice tone-danger assignment-notice" role="alert">{copy.errors[error]}</p> : null}
      {tasks === null ? (
        <div className="empty-state centered" role="alert"><strong>{messages.dashboard.noDataTitle}</strong></div>
      ) : tasks.length === 0 ? (
        <div className="empty-state centered"><strong>{copy.mine.empty}</strong></div>
      ) : (
        <>
        <ul className="branch-detail-list assignment-list" id="my-assignments-list">
          {list.visible.map((task) => {
            const busy = pending && busyId === task.id;
            const asBackup = task.assigneeId !== userId;
            const tripTask = Boolean(tripStartPath && task.vehicleId);
            return (
              <li key={task.id} data-focus={`task:${task.id}`} className={task.id === focusId ? "is-focused" : undefined}>
                <span className={`icon-tile ${STATUS_TONE[task.status]}`} aria-hidden="true"><ClipboardIcon /></span>
                <div>
                  <strong className="assignment-description" dir="auto">{task.description}</strong>
                  <small>{[typeLabel(task, locale, messages), task.branch, asBackup ? fill(copy.mine.asBackup, { name: task.assignee }) : task.backup ? fill(copy.mine.backup, { name: task.backup }) : null].filter(Boolean).join(" · ")}</small>
                  {vehicleLine(task, messages) ? <small>{vehicleLine(task, messages)}</small> : null}
                  <small>{[timeline(task, messages, format), dueLine(task, messages, format)].filter(Boolean).join(" · ")}</small>
                  {tripTask && canAdvance(task, userId) ? <small className="field-hint">{copy.mine.vehicleTaskHint}</small> : null}
                </div>
                <span className="assignment-actions">
                  <LateBadge task={task} now={now} messages={messages} />
                  <span className={`status sm ${STATUS_TONE[task.status]}`}>{copy.statuses[task.status]}</span>
                  {/* Driver vehicle tasks: the trip action and the task action are separate; ending a trip never completes the task. */}
                  {tripTask && canAdvance(task, userId) ? (
                    task.id === activeTripTaskId
                      ? <Link className="btn compact secondary" href="/trips">{copy.mine.tripInProgress}</Link>
                      : <Link className={`btn compact ${task.status === "new" ? "primary" : "secondary"}`} href={`${tripStartPath}${task.id}`}>{copy.mine.startTrip}</Link>
                  ) : null}
                  {canAdvance(task, userId) && !(tripTask && task.status === "new") ? (
                    <button type="button" className={`btn compact ${task.status === "new" ? "primary" : "secondary"}`} onClick={() => advance(task)} disabled={pending} aria-busy={busy || undefined}>
                      {busy ? copy.mine.saving : task.status === "new" ? copy.mine.start : tripTask ? copy.mine.completeTask : copy.mine.complete}
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
        {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} fit={list.fit} shown={format.number(list.visible.length)} total={format.number(list.total)} controls="my-assignments-list" /> : null}
        </>
      )}
    </section>
  );
}

export function ClipboardIcon() {
  return <svg viewBox="0 0 24 24"><path d="M9 4h6v3H9zM7 5H5v16h14V5h-2" /><path d="m9 14 2 2 4-4" /></svg>;
}
