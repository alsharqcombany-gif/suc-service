"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "@/components/offline/router";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { DriverAddTripButton } from "@/components/driver/driver-start-trip";
import { EndDriverTripDialog, TripLines } from "@/components/driver/driver-trips";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { formatters } from "@/components/fleet/format";
import { CheckIcon, PlusIcon, StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { TRIP_TONE } from "@/components/fleet/tones";
import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { refreshPage } from "@/components/layout/page-refresh";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { NOT_NOW } from "@/features/live/task";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { ActiveReportCard } from "@/components/worker/active-report-card";
import { useWaitForWindow } from "@/components/dashboard/wait-for-window";
import { LeavingTask, showTaskDone, TaskDonePopup } from "@/components/dashboard/task-done";
import { useStartTaskDialog, type StartTaskChoices } from "@/components/worker/start-task-dialog";
import { useTaskActions } from "@/components/worker/work-task-row";
import type { AssignedTask } from "@/features/assignments/model";
import { OnDevice } from "@/components/offline/on-device";
import { useOffline, useSignOutGuard } from "@/components/offline/offline-provider";
import { useEndTrip, useLocalAssignments, useLocalReports, useLocalTrips, useRefresh } from "@/components/offline/use-local";
import { isUnsent } from "@/features/offline/model";
import { tripNumber } from "@/features/offline/overlay";
import { signOut } from "@/features/auth/actions";
import type { MyTripsData } from "@/features/trips/server";
import type { WorkReport } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/** The task may be finished elsewhere (the backup person, Follow-up closing a trip, a hold decided): checked this often. */
const REFRESH_MS = 30_000;
/** A refresh put off because something is being filled in. */
const RETRY_MS = 1_500;

/**
 * What a Worker or Driver sees while a task is active (user request 2026-12-20): the task, its actions
 * and nothing else. The server refuses everything else (`authorize`, `duringTask`), so this is the
 * view of that rule, not the rule. null parts could not be loaded; undefined parts do not apply.
 */
export function ActiveTaskView({ locale, messages, role, userId, reports: serverReports, assignments: serverAssignments, trips: serverTrips, choices }: Readonly<{
  locale: Locale;
  messages: Messages;
  role: "worker" | "driver";
  userId: string;
  reports: WorkReport[] | null | undefined;
  assignments: AssignedTask[] | null | undefined;
  trips: MyTripsData | null | undefined;
  /** Worker: what the form for a higher-priority task offers. */
  choices: StartTaskChoices;
}>) {
  useWaitForWindow();
  const copy = messages.operations.lock;
  const router = useRouter();
  const refresh = useRefresh();
  const offline = useOffline();
  // With what was done on this device: a task finished here is over for the person, sent or not.
  const localReports = useLocalReports(serverReports);
  const reports = localReports?.filter((report) => report.status === "in_progress") ?? (serverReports as null | undefined);
  const localAssignments = useLocalAssignments(serverAssignments);
  const assignments = localAssignments === serverAssignments ? serverAssignments : localAssignments?.filter((task) => task.status !== "completed");
  const trips = useLocalTrips(serverTrips);
  const toast = useToast();
  const signOutGuard = useSignOutGuard();
  const addTask = useStartTaskDialog({ locale, messages, ...choices });
  const taskActions = useTaskActions(messages, addTask.show);
  const setTripActive = useFieldAccess()?.setTripActive;
  const activeTripId = trips?.activeTripId ?? null;
  const trip = trips?.open.find((item) => item.id === activeTripId) ?? null;
  // Positions change during a trip and nothing announces them; tasks and holds are announced.
  useSafeRefresh(REFRESH_MS, { live: !trip });
  // Keeps location tracking in step with the trip state, as on "My trips".
  useEffect(() => { if (trips) setTripActive?.(activeTripId !== null); }, [trips, activeTripId, setTripActive]);

  // Two own tasks at most: the one in hand, and the paused one behind it. Only the one in hand is shown;
  // when its time ran out, the first runs again, so both are.
  // One started here while the first is paused is the higher-priority one: the server says so once it has it.
  const priority = reports?.find((report) => report.interrupts) ?? (reports && reports.length > 1 ? reports.find((report) => !serverReports?.some((known) => known.id === report.id)) : null) ?? null;
  const first = reports?.find((report) => report !== priority && !report.interrupts) ?? null;
  const waitsBehind = Boolean(first?.holds.paused && first.holds.priorityOpen);
  const shown = [priority, waitsBehind ? null : first].filter((report) => report !== null);
  // The first task resumes at a known time: show it then, not at the next refresh.
  const resumesAt = first?.holds.until ?? null;
  useEffect(() => {
    if (!resumesAt) return;
    let timer: number | undefined;
    let stopped = false;
    const refresh = async () => {
      if (await refreshPage(() => { if (!stopped) router.refresh(); }) === NOT_NOW && !stopped) timer = window.setTimeout(refresh, RETRY_MS);
    };
    timer = window.setTimeout(refresh, Math.max(1_000, Date.parse(resumesAt) - Date.now() + 1_000));
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [resumesAt, router]);

  const nothing = !reports?.length && !assignments?.length && !trip;
  // Everything was finished on this device and waits to be sent: the next one can be started from here.
  const allDone = nothing && Boolean(offline?.on && (serverReports?.length || serverAssignments?.length || serverTrips?.activeTripId));
  const unknown = !allDone && (reports === null || assignments === null || trips === null || nothing);
  // Said in a popup, over the dashboard that comes next (user request 2026-12-29). Refused by the server: the task is back.
  // Opened while a task finished earlier is still being sent, there is nothing to say: it was not finished just now.
  const hadWork = useRef(false);
  const ready = offline?.state.ready ?? true;
  useEffect(() => {
    if (!allDone) showTaskDone(false);
    else if (hadWork.current) showTaskDone(true);
    if (ready && !nothing) hadWork.current = true;
  }, [allDone, nothing, ready]);
  const nextWork = role === "worker" ? <button type="button" className="btn primary" onClick={() => { showTaskDone(false); addTask.show(); }}><PlusIcon />{messages.monitor.workerDashboard.addTask}</button>
    : trips ? <DriverAddTripButton locale={locale} messages={messages} data={trips}
      onStarted={(saved) => { showTaskDone(false); toast.show(saved && offline ? offline.copy.saved.toast : messages.driver.trips.started); refresh(true); }} /> : null;
  /** Driver: the trip of the active task starts from its card; any other trip is refused. */
  const startTrip = (task: AssignedTask) => {
    if (!trips || trip || role !== "driver") return null;
    const only: MyTripsData = { ...trips, start: { ...trips.start, assignments: trips.start.assignments.filter((item) => item.taskId === task.id) } };
    return <DriverAddTripButton locale={locale} messages={messages} data={only} initialTaskId={task.id} taskOnly label={messages.assignments.mine.startTrip}
      onStarted={(saved) => { toast.show(saved && offline ? offline.copy.saved.toast : messages.driver.trips.started); refresh(true); }} />;
  };

  const stage = shown.length > 0;
  const signOutButton = <form action={signOut} onSubmit={signOutGuard.onSubmit}><input type="hidden" name="locale" value={locale} /><button className="btn secondary" type="submit">{messages.auth.signOut}</button></form>;

  return (
    <>
      {/* A task's own card has its title and is all there is to see: the same card, in the same spot, as the form it started from (user design 2027-01-02). */}
      {stage ? null : <DashboardHeader title={allDone ? copy.doneTitle : copy.title} description={allDone ? copy.doneHeading : copy.description} messages={messages} showControls={false} showHeaderImage={false}
        action={<div className="active-task-actions">{signOutButton}</div>} />}
      {unknown ? <p className="notice tone-warning" role="status">{copy.unknown}</p> : null}
      {allDone && offline ? (
        <LeavingTask online={offline.state.online && offline.state.uploading === null}><section className="active-task-done" aria-label={copy.doneTitle}>
          <span className="active-task-done-icon" aria-hidden="true"><CheckIcon /></span>
          <p className="active-task-done-text">{copy.doneText}</p>
          {/* Without a connection the work is still on the device. */}
          {!offline.state.online && offline.state.ops.some(isUnsent) ? <p className="notice tone-success" role="status">{offline.copy.saved.toast} <Link href="/account/sync">{offline.copy.bar.details}</Link></p> : null}
          <div className="form-actions">
            {nextWork}
          </div>
        </section></LeavingTask>
      ) : null}
      <section className={`active-task-cards${stage ? " task-stage" : ""}`} aria-label={copy.title}>
        {stage ? <h1 className="sr-only">{copy.title}</h1> : null}
        {shown.map((report) => (
          <ActiveReportCard key={`${report.id}:${offline?.state.ready ?? true}`} report={report} behind={report === priority ? first : null} locale={locale} messages={messages} actions={taskActions} addTask={addTask.button} taskTypes={choices.taskTypes} />
        ))}
        {assignments?.length ? <MyAssignmentsPanel tasks={assignments} userId={userId} locale={locale} messages={messages} tripAction={role === "driver" ? startTrip : undefined} /> : null}
        {trip && trips ? <ActiveTripCard locale={locale} messages={messages} role={role} data={trips} onEnded={(message, saved) => { toast.show(saved && offline ? offline.copy.saved.toast : message); refresh(true); }} /> : null}
        {stage ? <div className="task-stage-out">{signOutButton}</div> : null}
      </section>
      {signOutGuard.node}
      <TaskDonePopup messages={messages} action={nextWork} />
      {addTask.node}
      {taskActions.node}
      {toast.node}
    </>
  );
}

export function ActiveTripCard({ locale, messages, role, data, onEnded }: Readonly<{ locale: Locale; messages: Messages; role: "worker" | "driver"; data: Pick<MyTripsData, "open" | "activeTripId"> & Readonly<{ start: Pick<MyTripsData["start"], "assignments"> }>; onEnded: (message: string, saved: boolean) => void }>) {
  const tx = useContentText();
  const copy = messages.operations.lock;
  const text = messages.fleet.trips;
  const format = formatters(locale);
  const trip = data.open.find((item) => item.id === data.activeTripId)!;
  const task = trip.assignedTaskId ? tx(data.start.assignments.find((item) => item.taskId === trip.assignedTaskId)?.description) ?? null : null;
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const endLabel = messages.driver.trips.end;
  const endTrip = useEndTrip();

  /** A Worker's trip has no odometer reading: one confirmation ends it. */
  async function endWorkerTrip() {
    if (!(await confirm({ title: endLabel, message: text.endConfirm, confirmLabel: endLabel, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await endTrip(trip).catch(() => ({ ok: false as const, error: "failed" as const, message: undefined }));
      if (!result.ok) return setError(result.message ?? text.errors[result.error]);
      onEnded(text.ended, result.saved);
    });
  }

  return (
    <Card as="article" kind="page" titleId="active-trip-title" aria-labelledby="active-trip-title" title={copy.trip} description={copy.tripDescription}
      actions={<span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>}>
      <div className="row-list">
        <div className="row-item">
          <div className="row-text">
            <strong>{trip.plate ?? text.noVehicle}{tripNumber(trip)}</strong>
            <small>{format.dateTime(trip.startedAt)}</small>
            <TripLines trip={trip} messages={messages} format={format} task={task} compact />
            <OnDevice record={trip} />
            {error ? <small className="notice tone-danger" role="alert">{error}</small> : null}
          </div>
          <button type="button" className="btn compact primary" onClick={() => (role === "driver" ? setEnding(true) : void endWorkerTrip())} disabled={pending} aria-busy={pending || undefined}>{endLabel}</button>
        </div>
      </div>
      <EndDriverTripDialog open={ending} trip={trip} task={task} locale={locale} messages={messages} onClose={() => setEnding(false)}
        onEnded={(saved) => { setEnding(false); onEnded(task ? messages.driver.trips.endedTaskOpen : messages.driver.trips.ended, saved); }} />
      {confirmNode}
    </Card>
  );
}
