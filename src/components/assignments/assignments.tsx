"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import type { ContentText } from "@/features/translation/model";
import { useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { FleetModal, ModalActions, ModalTabPanel, ModalTabs } from "@/components/fleet/modal";
import { CancelIcon, LocationIcon, NextIcon, SendIcon } from "@/components/fleet/modal-icons";
import { fill, formatters, toLocalInput } from "@/components/fleet/format";
import { isTaskLate } from "@/features/notifications/alerts";
import { acceptMyTask, advanceMyTask, assignTask, holdMyTask, resumeMyTask } from "@/features/assignments/actions";
import { LocationDialog } from "@/components/communications/location-dialog";
import { lookUp } from "@/components/communications/location-card";
import { locationMessage, readPlace, type MapPoint } from "@/features/communications/text";
import type { HoldError } from "@/features/work/holds";
import { sendHoldWithVoice } from "@/features/work/send-hold-voice";
import { HoldDialog } from "@/components/worker/hold-dialog";
import { awaitsAcceptance, canAccept, canAdvance, canHold, canResume, countByStage, DESCRIPTION_MAX, handover, mustAccept, sortAssignments, startsLater, TASK_MINUTES_MAX, TASK_MINUTES_MIN, taskStage, waitsForShift, TASK_STAGES, type AssignedTask, type AssignmentError, type TaskStage } from "@/features/assignments/model";
import type { BranchTeamMember } from "@/features/assignments/server";
import { AUTO_CLOSE_TIMES, taskTypeName, type TaskTypeOption } from "@/features/work/model";
import { IconSelect } from "@/components/fleet/icon-select";
import { TaskTypeIcon } from "@/components/excellence/task-type-icon";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DASHBOARD_PAGE_SIZE, LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { useFocusTarget } from "@/components/layout/focus-target";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { Card } from "@/components/layout/card";
import { useClock } from "@/components/layout/use-clock";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useToast } from "@/components/fleet/toast";
import { useOffline } from "@/components/offline/offline-provider";
import { useLocalAssignments, useRecord, useRefresh, useTripTask } from "@/components/offline/use-local";
import { useContentText } from "@/components/i18n/content-text";

/** Tone per live stage: scheduled is neutral, waiting for a reply is pending (brand), as in the design system's badge mapping. */
export const STAGE_TONE: Record<TaskStage, string> = { scheduled: "tone-neutral", awaiting_shift: "tone-neutral", awaiting_acceptance: "tone-brand", not_started: "tone-info", in_progress: "tone-warning", on_hold: "tone-violet", completed: "tone-success", auto_closed: "tone-danger" };

/** While a task is on hold, waits for a decision on a hold, or starts later, the list is read again this often (a 15-minute hold ends by itself). */
const HOLD_REFRESH_MS = 30_000;
const watchesClock = (task: AssignedTask) => task.hold.paused || task.hold.requested || (task.status === "new" && task.scheduledAt !== null);

function typeLabel(task: AssignedTask, locale: Locale, messages: Messages, tx: ContentText): string {
  return task.taskType ? tx(taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes)) : messages.assignments.noType;
}

/** The vehicle and card a task is about, for its meta line. */
function vehicleLine(task: AssignedTask, messages: Messages): string | null {
  const copy = messages.assignments.mine;
  const parts = [task.plate ? fill(copy.vehicle, { plate: task.plate }) : null, task.cardNumber !== null ? fill(copy.card, { number: String(task.cardNumber) }) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The start time of a task not started yet; null otherwise. */
function startLine(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string | null {
  return task.scheduledAt && task.status === "new" ? fill(messages.assignments.startsAtLine, { time: format.dateTime(task.scheduledAt) }) : null;
}

/** The hold of a task in progress: until when (or until resumed), a request waiting or rejected, and the reason; null when none. */
function holdLine(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>, tx: ContentText): string | null {
  if (task.status !== "in_progress") return null;
  const copy = messages.assignments.hold;
  const ops = messages.operations.hold;
  const state = task.hold.paused ? (task.hold.until ? fill(copy.onHold, { time: format.time(task.hold.until) }) : copy.onHoldOpen)
    : task.hold.requested ? ops.pending : task.hold.rejected ? ops.rejected : null;
  const reason = task.hold.paused || task.hold.requested ? fill(ops.reasonLine, { reason: tx(task.hold.entries.at(-1)?.reason) ?? messages.faults.report.voice }) : null;
  const used = task.hold.count > 0 ? fill(ops.summary, { count: format.number(task.hold.count), minutes: format.number(task.hold.minutes) }) : null;
  return [state, reason, used].filter(Boolean).join(" · ") || null;
}

/** Opens the task's place in maps; nothing when the task has none. */
function TaskLocationLink({ task, messages }: Readonly<{ task: AssignedTask; messages: Messages }>) {
  return task.location ? (
    <a className="assignment-location" href={locationMessage(task.location)} target="_blank" rel="noopener noreferrer"><LocationIcon />{messages.assignments.openLocation}</a>
  ) : null;
}

/** The due date, for its meta line; null when the task has none or is completed. */
function dueLine(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string | null {
  return task.dueAt && task.status !== "completed" ? fill(messages.assignments.dueAt, { time: format.dateTime(task.dueAt) }) : null;
}

/** The task's live stage (it follows acceptance, the shift and the status by itself). */
function StageBadge({ task, now, messages }: Readonly<{ task: AssignedTask; now: number; messages: Messages }>) {
  const stage = taskStage(task, now);
  return <span className={`status sm ${STAGE_TONE[stage]}`}>{messages.assignments.stages[stage]}</span>;
}

/** "Handed to someone else" / "Taken by backup", when the task left its first person. */
function HandoverBadge({ task, messages }: Readonly<{ task: AssignedTask; messages: Messages }>) {
  const kind = handover(task);
  return kind ? <span className="status sm tone-violet">{messages.assignments.handover[kind]}</span> : null;
}

/** "Overdue" next to a late task's status; `now` is the time the list was shown. */
function LateBadge({ task, now, messages }: Readonly<{ task: AssignedTask; now: number; messages: Messages }>) {
  return isTaskLate(task, now) ? <span className="status sm tone-danger">{messages.assignments.overdue}</span> : null;
}

/** "Time: 30 min", when the Admin gave the task one; until it is done, also when it closes by itself (2026-12-29). */
function minutesLine(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string | null {
  if (task.durationMinutes === null) return null;
  const time = fill(messages.operations.lock.minutesLine, { minutes: format.number(task.durationMinutes) });
  return task.status === "completed" || task.multiDay ? time : `${time} · ${fill(messages.assignments.closesAfter, { minutes: format.number(task.durationMinutes * AUTO_CLOSE_TIMES) })}`;
}

/** For the Admin: whether a task was accepted, until when it waits, and who did not accept it in time. */
function acceptanceLine(task: AssignedTask, now: number, locale: Locale, messages: Messages, format: ReturnType<typeof formatters>): string | null {
  const copy = messages.operations.accept;
  const missed = (task.missed ?? []).map((person) => (person.starLost ? fill(copy.starLost, { name: person.name }) : person.name));
  const state = task.awaitsShift ? (task.startsAt ? fill(copy.adminStarts, { time: format.dateTime(task.startsAt) }) : copy.adminNoShift) : awaitsAcceptance(task) && task.acceptBy
    ? Date.parse(task.acceptBy) > now ? fill(copy.waiting, { time: format.time(task.acceptBy) }) : copy.waitingLate
    : task.status === "new" && task.acceptedAt ? fill(copy.acceptedAt, { time: format.dateTime(task.acceptedAt) }) : null;
  return [state, missed.length > 0 ? fill(copy.missed, { names: new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(missed) }) : null].filter(Boolean).join(" · ") || null;
}

/** The latest step of a task, for its meta line. */
function timeline(task: AssignedTask, messages: Messages, format: ReturnType<typeof formatters>): string {
  const copy = messages.assignments;
  if (task.completedAt) return fill(task.autoClosed ? copy.autoClosedAt : copy.completedAt, { time: format.dateTime(task.completedAt) });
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
  const tx = useContentText();
  const copy = messages.assignments;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AssignmentError | null>(null);
  const [step, setStep] = useState<1 | 2>(1);
  const [description, setDescription] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [backupId, setBackupId] = useState("");
  const [taskType, setTaskType] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [multiDay, setMultiDay] = useState(false);
  const [minutes, setMinutes] = useState("");
  const [location, setLocation] = useState<MapPoint | null>(null);
  const [choosingPlace, setChoosingPlace] = useState(false);
  // A ready location (map link or coordinates) pasted instead of choosing on the map.
  const [placeText, setPlaceText] = useState("");
  const [placeState, setPlaceState] = useState<"idle" | "finding" | "failed">("idle");
  const placeRead = useRef(0);
  const eligible = team.filter((person) => person.role !== null && !person.closed);
  const forDriver = eligible.find((person) => person.id === assigneeId)?.role === "driver";
  const assigneeRole = eligible.find((person) => person.id === assigneeId)?.role ?? null;
  // Off shift, a Worker's or Driver's task waits for their next shift, and only then do the 10 minutes to accept begin.
  const shift = eligible.find((person) => person.id === assigneeId)?.availability ?? null;
  const shiftNote = !shift || shift.working || !mustAccept(assigneeRole) ? null
    : shift.nextShiftAt ? fill(messages.operations.accept.dialogStarts, { time: formatters(locale).dateTime(shift.nextShiftAt) }) : messages.operations.accept.dialogNoShift;
  const status = messages.operations.availability;
  // Whether they are available and on shift, the two things a task needs to reach them in time.
  const option = (person: BranchTeamMember) => [
    person.name,
    person.role ? copy.roles[person.role] : null,
    person.availability ? (person.availability.available ? status.available : status.busy) : null,
    person.availability ? (person.availability.working ? status.working : status.notWorking) : null,
  ].filter(Boolean).join(" · ");

  function reset() {
    setError(null);
    setStep(1);
    setDescription("");
    setAssigneeId("");
    setBackupId("");
    setTaskType("");
    setVehicleId("");
    setScheduledAt("");
    setMultiDay(false);
    setMinutes("");
    choosePlace(null);
    setChoosingPlace(false);
  }

  /** Sets the place from the map, or removes it; a pasted link still being read is ignored. */
  function choosePlace(point: MapPoint | null) {
    placeRead.current += 1;
    setLocation(point);
    setPlaceText("");
    setPlaceState("idle");
  }

  async function readPlaceText(value: string) {
    const read = ++placeRead.current;
    const place = readPlace(value);
    setPlaceText(value);
    setLocation(place?.point ?? null);
    if (error === "invalidLocation") setError(null);
    if (!place || place.point) return setPlaceState(place || !value.trim() ? "idle" : "failed");
    setPlaceState("finding");
    const found = await lookUp(place.url);
    if (read !== placeRead.current) return;
    setLocation(found?.point ?? null);
    setPlaceState(found?.point ? "idle" : "failed");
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
    // A pasted location that was not understood is never dropped silently.
    if (placeText.trim() && !location) {
      setError("invalidLocation");
      return;
    }
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const input = { branchId, assigneeId, backupId, taskType: data.get("taskType"), description, vehicleId: forDriver ? vehicleId : "", scheduledAt, multiDay: multiDay && assigneeRole !== "supervisor", durationMinutes: assigneeRole === "worker" ? minutes : "", location };
      const result = await nowOrLater({ action: "tasks.assign", args: [input], label: `${assignee.name}: ${description}` }, () => assignTask(input));
      if (isLater(result)) {
        reset();
        onClose();
      } else if (result.ok) {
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
    <>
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
                  {shiftNote ? <p className="notice tone-warning" role="status">{shiftNote}</p> : null}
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
                  <div className="field">
                    <label className="field-label" htmlFor="assign-task-type">{copy.form.type}</label>
                    <IconSelect
                      id="assign-task-type"
                      name="taskType"
                      value={taskType}
                      placeholder={copy.form.typeNone}
                      choices={[
                        { id: "", label: copy.form.typeNone, icon: <TagIcon /> },
                        ...(taskTypes ?? []).map((choice) => ({ id: choice.key, label: tx(taskTypeName(choice.key, choice.names, locale, messages.monitor.taskTypes)), icon: <TaskTypeIcon type={choice.key} imageUrl={choice.imageUrl} /> })),
                      ]}
                      onChange={setTaskType}
                      invalid={error === "invalidTaskType"}
                      disabled={busy}
                    />
                  </div>
                  {forDriver ? (
                    <label className="field">
                      <span className="field-label">{copy.form.vehicle}</span>
                      <span className="assign-select">
                        <CarIcon />
                        <select className="select" name="vehicleId" value={vehicleId} onChange={(event) => setVehicleId(event.currentTarget.value)} aria-describedby="assign-vehicle-hint" aria-invalid={error === "invalidVehicle" || undefined}>
                          <option value="">{copy.form.vehicleNone}</option>
                          {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate}{vehicle.description ? ` · ${tx(vehicle.description)}` : ""}</option>)}
                        </select>
                      </span>
                      <small id="assign-vehicle-hint" className="field-hint">{copy.form.vehicleHint}</small>
                    </label>
                  ) : null}
                  <label className="field">
                    <span className="field-label">{copy.form.scheduledAt}</span>
                    <input
                      className="input"
                      name="scheduledAt"
                      type="datetime-local"
                      value={scheduledAt}
                      min={toLocalInput(new Date().toISOString())}
                      onChange={(event) => setScheduledAt(event.currentTarget.value)}
                      aria-describedby="assign-start-hint"
                      aria-invalid={error === "invalidStartTime" || undefined}
                    />
                    <small id="assign-start-hint" className="field-hint">{copy.form.scheduledHint}</small>
                  </label>
                  <div className="field">
                    <label className="field-label" id="assign-location-label" htmlFor="assign-location-text">{copy.form.location}</label>
                    <input
                      id="assign-location-text"
                      className="input"
                      type="text"
                      dir="auto"
                      autoComplete="off"
                      maxLength={2000}
                      placeholder={copy.form.locationPaste}
                      value={placeText}
                      onChange={(event) => void readPlaceText(event.currentTarget.value)}
                      aria-describedby="assign-location-status assign-location-hint"
                      aria-invalid={placeState === "failed" || error === "invalidLocation" || undefined}
                    />
                    <small id="assign-location-status" className={placeState === "failed" ? "field-hint is-error" : "field-hint"} role="status">{placeState === "finding" ? copy.form.locationFinding : placeState === "failed" ? copy.form.locationNotFound : placeText && location ? copy.form.locationFound : copy.form.locationOr}</small>
                    <button type="button" id="assign-location" className="input driver-destination-field" onClick={() => setChoosingPlace(true)} aria-haspopup="dialog" aria-labelledby="assign-location-label assign-location" aria-describedby="assign-location-hint">
                      <LocationIcon />
                      <span className={location ? undefined : "is-placeholder"}>{location ? <bdi dir="ltr">{location.lat.toFixed(6)}, {location.lng.toFixed(6)}</bdi> : copy.form.locationChoose}</span>
                      {location ? <span className="driver-destination-change">{copy.form.locationChange}</span> : null}
                    </button>
                    <small id="assign-location-hint" className="field-hint">{copy.form.locationHint}</small>
                    {location ? <button type="button" className="btn secondary compact assign-location-remove" onClick={() => choosePlace(null)}><CancelIcon />{copy.form.locationRemove}</button> : null}
                  </div>
                  {assigneeRole === "worker" ? (
                    <label className="field">
                      <span className="field-label">{messages.operations.lock.minutes}</span>
                      <input className="input" type="number" inputMode="numeric" min={TASK_MINUTES_MIN} max={TASK_MINUTES_MAX} step={1} value={minutes} onChange={(event) => setMinutes(event.currentTarget.value)} aria-describedby="assign-minutes-hint" aria-invalid={error === "invalidDuration" || undefined} />
                      <small id="assign-minutes-hint" className="field-hint">{messages.operations.lock.minutesHint}</small>
                    </label>
                  ) : null}
                  {assigneeRole === "worker" || assigneeRole === "driver" ? (
                    <label className="branch-evaluation-toggle">
                      <input type="checkbox" checked={multiDay} onChange={(event) => setMultiDay(event.currentTarget.checked)} />
                      <span><strong>{messages.operations.lock.multiDay}</strong><small>{messages.operations.lock.multiDayHint}</small></span>
                    </label>
                  ) : null}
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
              {/* Distinct keys: otherwise React turns the Continue button into Submit during its own click, and that click assigns the task. */}
              {step === 1 ? (
                <button key="continue" className="btn primary" type="button" onClick={continueToDetails}><NextIcon />{copy.form.continue}</button>
              ) : (
                <button key="submit" className="btn primary" type="submit" disabled={placeState === "finding"} aria-busy={busy || undefined}><SendIcon />{busy ? copy.form.submitting : copy.form.submit}</button>
              )}
              <button className="btn secondary" type="button" onClick={close} disabled={busy}><CancelIcon />{copy.form.cancel}</button>
            </ModalActions>
          </fieldset>
        </form>
      ) : null}
    </FleetModal>
    {/* Beside the form, not inside it: its buttons never submit the task. The position is asked for only by its button. */}
    <LocationDialog
      open={open && choosingPlace}
      locale={locale}
      branchId={branchId}
      messages={messages}
      labels={{ title: copy.form.locationTitle, hint: copy.form.locationDialogHint, picked: copy.form.locationPicked, submit: copy.form.locationUse }}
      initial={location}
      positionOnRequest
      onClose={() => setChoosingPlace(false)}
      onSend={(point) => { choosePlace(point); setChoosingPlace(false); }}
    />
    </>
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

/** Counts per live stage, as small badges; the waiting stages only when some task is in them. */
function StatusCounts({ tasks, now, messages }: Readonly<{ tasks: readonly AssignedTask[]; now: number; messages: Messages }>) {
  const counts = countByStage(tasks, now);
  return (
    <span className="assignment-counts">
      {TASK_STAGES.filter((stage) => counts[stage] > 0 || stage === "not_started" || stage === "in_progress" || stage === "completed").map((stage) => (
        <span key={stage} className={`status sm ${STAGE_TONE[stage]}`}>{messages.assignments.stages[stage]} · {counts[stage]}</span>
      ))}
    </span>
  );
}

/** The branch's assigned tasks with their status (Admin). */
export function BranchAssignmentsList({ tasks, locale, messages }: Readonly<{ tasks: readonly AssignedTask[]; locale: Locale; messages: Messages }>) {
  const tx = useContentText();
  const copy = messages.assignments;
  const format = formatters(locale);
  // The stage follows the clock (a start time comes, a 15-minute hold ends); decisions arrive as live updates.
  const watching = tasks.some((task) => watchesClock(task));
  const now = useClock(15_000, watching);
  useSafeRefresh(HOLD_REFRESH_MS, { enabled: watching });
  const sorted = useMemo(() => sortAssignments(tasks), [tasks]);
  // A direct link (`?task=`, from a notification or alert) shows that task, scrolled to and highlighted.
  const focusId = useFocusTarget("task", sorted);
  const list = useLoadMore(sorted, DASHBOARD_PAGE_SIZE, null, focusId ? sorted.findIndex((task) => task.id === focusId) : -1);
  if (tasks.length === 0) return <div className="empty-state centered branch-detail-empty"><strong>{copy.branch.empty}</strong></div>;
  return (
    <>
      <div className="assignment-summary"><StatusCounts tasks={tasks} now={now} messages={messages} /></div>
      <ul className="branch-detail-list assignment-list" id="branch-assignments-list">
        {list.visible.map((task) => (
          <li key={task.id} data-focus={`task:${task.id}`} className={task.id === focusId ? "is-focused" : undefined}>
            <span className={`icon-tile ${STAGE_TONE[taskStage(task, now)]}`} aria-hidden="true"><ClipboardIcon /></span>
            <div>
              <strong className="assignment-description" dir="auto">{tx(task.description)}</strong>
              <small>{[typeLabel(task, locale, messages, tx), task.multiDay ? messages.operations.lock.multiDay : null, minutesLine(task, messages, format), fill(copy.branch.responsible, { name: task.assignee }), task.backup ? fill(copy.branch.backup, { name: task.backup }) : null, vehicleLine(task, messages)].filter(Boolean).join(" · ")}</small>
              <small>{[timeline(task, messages, format), startLine(task, messages, format), dueLine(task, messages, format)].filter(Boolean).join(" · ")}</small>
              <TaskLocationLink task={task} messages={messages} />
              {acceptanceLine(task, now, locale, messages, format) ? <small>{acceptanceLine(task, now, locale, messages, format)}</small> : null}
              {holdLine(task, messages, format, tx) ? <small>{holdLine(task, messages, format, tx)}</small> : null}
            </div>
            <span className="assignment-actions">
              <LateBadge task={task} now={now} messages={messages} />
              <HandoverBadge task={task} messages={messages} />
              <StageBadge task={task} now={now} messages={messages} />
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
export function MyAssignmentsPanel({ tasks: serverTasks, userId, locale, messages, className, tripStartPath, activeTripTaskId: serverTripTaskId = null, tripAction }: Readonly<{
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
  /** Driver, on the active-task card: starts the trip of a task with a vehicle there, instead of the links to My trips (null: its trip is under way). */
  tripAction?: (task: AssignedTask) => ReactNode;
}>) {
  const tx = useContentText();
  const copy = messages.assignments;
  const accept = messages.operations.accept;
  const format = formatters(locale);
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useRecord();
  const tasks = useLocalAssignments(serverTasks);
  const activeTripTaskId = useTripTask(serverTripTaskId);
  const toast = useToast();
  // While a task waits for this person's acceptance the deadline runs, and the task may go to someone else.
  const offered = (tasks ?? []).some((task) => canAccept(task, userId));
  const watching = (tasks ?? []).some((task) => watchesClock(task));
  const now = useClock(15_000, offered || watching);
  // A waiting task is offered when the shift begins: the page shows it then.
  const waiting = (tasks ?? []).some((task) => waitsForShift(task, userId));
  useSafeRefresh(30_000, { enabled: offered || waiting || watching });
  const [holding, setHolding] = useState<AssignedTask | null>(null);
  const [openEnded, setOpenEnded] = useState(false);
  const [holdError, setHoldError] = useState<HoldError | null>(null);
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<AssignmentError | null>(null);
  const sorted = useMemo(() => (tasks ? sortAssignments(tasks) : []), [tasks]);
  // A direct link (`?task=`, from a notification or alert) shows that task, scrolled to and highlighted.
  const focusId = useFocusTarget("task", sorted);
  const list = useLoadMore(sorted, DASHBOARD_PAGE_SIZE, null, focusId ? sorted.findIndex((task) => task.id === focusId) : -1);

  function acceptTask(task: AssignedTask) {
    setBusyId(task.id);
    setError(null);
    startTransition(async () => {
      const result = await acceptMyTask(task.id).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (result.ok) toast.show(accept.accepted);
      else setError(result.error);
      refreshNavBadges();
      refresh();
      setBusyId(null);
    });
  }

  /** Holds (2026-12-22): 15 minutes (at once the first time) or open-ended (by request), with a reason; then Resume. */
  function changeHold(task: AssignedTask, change: () => Promise<{ ok: true; outcome?: "granted" | "requested" } | { ok: false; error: HoldError }>) {
    setBusyId(task.id);
    setError(null);
    startTransition(async () => {
      const result = await change().catch(() => ({ ok: false as const, error: "failed" as const }));
      setHoldError(result.ok ? null : result.error);
      if (result.ok) {
        setHolding(null);
        toast.show(result.outcome === "requested" ? messages.operations.hold.requested : result.outcome === "granted" ? copy.hold.added : messages.operations.hold.resumed);
      }
      refresh();
      setBusyId(null);
    });
  }

  function sendHold(event: FormEvent<HTMLFormElement>, voice: Blob | null) {
    event.preventDefault();
    if (!holding || pending) return;
    const reason = new FormData(event.currentTarget).get("reason");
    const task = holding;
    changeHold(task, () => voice ? sendHoldWithVoice("assigned", task.id, openEnded, voice) : holdMyTask(task.id, reason, openEnded));
  }

  function advance(task: AssignedTask) {
    setBusyId(task.id);
    setError(null);
    startTransition(async () => {
      if (record) {
        const sent = await record([{ kind: "assigned.advance", entityId: task.id, payload: { from: task.status }, label: task.description.slice(0, 60) }]);
        if (!sent.ok) {
          if (sent.message) toast.show(sent.message);
          else setError((sent.error in copy.errors ? sent.error : "failed") as AssignmentError);
        } else if (sent.saved && offline) toast.show(offline.copy.saved.toast);
        else refreshNavBadges();
        refresh(sent.ok);
        setBusyId(null);
        return;
      }
      const result = await advanceMyTask(task.id, task.status).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) setError(result.error);
      // Starting a task lowers the sidebar's "new tasks" badge.
      else refreshNavBadges();
      refresh();
      setBusyId(null);
    });
  }

  return (
    <Card className={`assignment-panel${className ? ` ${className}` : ""}`} aria-labelledby="my-assignments-title" titleId="my-assignments-title" title={copy.mine.title} description={copy.mine.description}>
      {tasks && tasks.length > 0 ? <div className="assignment-summary"><StatusCounts tasks={tasks} now={now} messages={messages} /></div> : null}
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
            const tripTask = Boolean((tripStartPath || tripAction) && task.vehicleId);
            // Accepting comes first: until then the task cannot be started.
            // Before its start time nobody accepts or starts it; on hold it is not completed.
            const later = startsLater(task, now);
            const toAccept = canAccept(task, userId) && !later;
            const waits = waitsForShift(task, userId);
            const advances = canAdvance(task, userId) && !toAccept && !waits && !later && !task.hold.paused;
            return (
              <li key={task.id} data-focus={`task:${task.id}`} className={task.id === focusId ? "is-focused" : undefined}>
                <span className={`icon-tile ${STAGE_TONE[taskStage(task, now)]}`} aria-hidden="true"><ClipboardIcon /></span>
                <div>
                  <strong className="assignment-description" dir="auto">{tx(task.description)}</strong>
                  <small>{[typeLabel(task, locale, messages, tx), task.multiDay ? messages.operations.lock.multiDay : null, minutesLine(task, messages, format), tx(task.branch), asBackup ? fill(copy.mine.asBackup, { name: task.assignee }) : task.backup ? fill(copy.mine.backup, { name: task.backup }) : null].filter(Boolean).join(" · ")}</small>
                  {vehicleLine(task, messages) ? <small>{vehicleLine(task, messages)}</small> : null}
                  <small>{[timeline(task, messages, format), startLine(task, messages, format), dueLine(task, messages, format)].filter(Boolean).join(" · ")}</small>
                  <TaskLocationLink task={task} messages={messages} />
                  {holdLine(task, messages, format, tx) ? <small role="status">{holdLine(task, messages, format, tx)}</small> : null}
                  {toAccept && task.acceptBy ? <small role="status">{Date.parse(task.acceptBy) > now ? fill(accept.before, { time: format.time(task.acceptBy) }) : accept.late}</small> : null}
                  {waits && !later ? <small role="status">{task.startsAt ? fill(accept.startsAtShift, { time: format.dateTime(task.startsAt) }) : accept.startsNoShift}</small> : null}
                  {tripTask && advances ? <small className="field-hint">{copy.mine.vehicleTaskHint}</small> : null}
                </div>
                <span className="assignment-actions">
                  <LateBadge task={task} now={now} messages={messages} />
                  <HandoverBadge task={task} messages={messages} />
                  <StageBadge task={task} now={now} messages={messages} />
                  {canResume(task, userId) ? (
                    <button type="button" className="btn compact primary" onClick={() => changeHold(task, () => resumeMyTask(task.id))} disabled={pending} aria-busy={busy || undefined}>{messages.operations.hold.resume}</button>
                  ) : null}
                  {canHold(task, userId) ? (
                    <button type="button" className="btn compact" onClick={() => { setHoldError(null); setOpenEnded(false); setHolding(task); }} disabled={pending}>{copy.hold.add}</button>
                  ) : null}
                  {toAccept ? (
                    <button type="button" className="btn compact primary" onClick={() => acceptTask(task)} disabled={pending} aria-busy={busy || undefined}>{busy ? accept.accepting : accept.button}</button>
                  ) : null}
                  {/* Driver vehicle tasks: the trip action and the task action are separate; ending a trip never completes the task. */}
                  {tripTask && advances ? tripAction ? tripAction(task) : (
                    task.id === activeTripTaskId
                      ? <Link className="btn compact secondary" href="/trips">{copy.mine.tripInProgress}</Link>
                      : <Link className={`btn compact ${task.status === "new" ? "primary" : "secondary"}`} href={`${tripStartPath}${task.id}`}>{copy.mine.startTrip}</Link>
                  ) : null}
                  {advances && !(tripTask && task.status === "new") ? (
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
      <HoldDialog open={holding !== null} title={copy.hold.title} description={copy.hold.description}
        quarterHint={holding?.hold.needsApproval ? copy.hold.quarterApproval : copy.hold.quarterHint} openEndedHint={copy.hold.openEndedHint} reasonPlaceholder={copy.hold.reasonPlaceholder}
        openEnded={openEnded} onOpenEndedChange={setOpenEnded} error={holdError ? messages.operations.hold.errors[holdError] : null} pending={pending}
        onSubmit={sendHold} onClose={() => setHolding(null)} messages={messages} />
      {toast.node}
    </Card>
  );
}

export function ClipboardIcon() {
  return <svg viewBox="0 0 24 24"><path d="M9 4h6v3H9zM7 5H5v16h14V5h-2" /><path d="m9 14 2 2 4-4" /></svg>;
}
