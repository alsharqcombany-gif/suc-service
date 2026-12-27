"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { DriverAddTripButton } from "@/components/driver/driver-start-trip";
import { EndDriverTripDialog, TripLines } from "@/components/driver/driver-trips";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { formatters } from "@/components/fleet/format";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { TRIP_TONE } from "@/components/fleet/tones";
import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { refreshPage } from "@/components/layout/page-refresh";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { NOT_NOW } from "@/features/live/task";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import { ActiveReportCard } from "@/components/worker/active-report-card";
import { useStartTaskDialog, type StartTaskChoices } from "@/components/worker/start-task-dialog";
import { useTaskActions } from "@/components/worker/work-task-row";
import type { AssignedTask } from "@/features/assignments/model";
import { signOut } from "@/features/auth/actions";
import { endOwnTrip } from "@/features/trips/actions";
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
export function ActiveTaskView({ locale, messages, role, userId, reports, assignments, trips, choices }: Readonly<{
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
  const copy = messages.operations.lock;
  const router = useRouter();
  const toast = useToast();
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
  const priority = reports?.find((report) => report.interrupts) ?? null;
  const first = reports?.find((report) => !report.interrupts) ?? null;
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

  const unknown = reports === null || assignments === null || trips === null || (!reports?.length && !assignments?.length && !trip);
  /** Driver: the trip of the active task starts from its card; any other trip is refused. */
  const startTrip = (task: AssignedTask) => {
    if (!trips || trip || role !== "driver") return null;
    const only: MyTripsData = { ...trips, start: { ...trips.start, assignments: trips.start.assignments.filter((item) => item.taskId === task.id) } };
    return <DriverAddTripButton locale={locale} messages={messages} data={only} initialTaskId={task.id} taskOnly label={messages.assignments.mine.startTrip}
      onStarted={() => { toast.show(messages.driver.trips.started); router.refresh(); }} />;
  };

  return (
    <>
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false}
        action={(
          <div className="active-task-actions">
            <form action={signOut}><input type="hidden" name="locale" value={locale} /><button className="btn secondary" type="submit">{messages.auth.signOut}</button></form>
          </div>
        )} />
      {unknown ? <p className="notice tone-warning" role="status">{copy.unknown}</p> : null}
      <section className="active-task-cards" aria-label={copy.title}>
        {shown.map((report) => (
          <ActiveReportCard key={report.id} report={report} behind={report === priority ? first : null} locale={locale} messages={messages} actions={taskActions} addTask={addTask.button} />
        ))}
        {assignments?.length ? <MyAssignmentsPanel tasks={assignments} userId={userId} locale={locale} messages={messages} tripAction={role === "driver" ? startTrip : undefined} /> : null}
        {trip && trips ? <ActiveTripCard locale={locale} messages={messages} role={role} data={trips} onEnded={(message) => { toast.show(message); router.refresh(); }} /> : null}
      </section>
      {addTask.node}
      {taskActions.node}
      {toast.node}
    </>
  );
}

function ActiveTripCard({ locale, messages, role, data, onEnded }: Readonly<{ locale: Locale; messages: Messages; role: "worker" | "driver"; data: MyTripsData; onEnded: (message: string) => void }>) {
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

  /** A Worker's trip has no odometer reading: one confirmation ends it. */
  async function endWorkerTrip() {
    if (!(await confirm({ title: endLabel, message: text.endConfirm, confirmLabel: endLabel, cancelLabel: messages.fleet.common.cancel, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await endOwnTrip().catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(text.errors[result.error]);
      onEnded(text.ended);
    });
  }

  return (
    <Card as="article" kind="page" titleId="active-trip-title" aria-labelledby="active-trip-title" title={copy.trip} description={copy.tripDescription}
      actions={<span className={`status sm ${TRIP_TONE[trip.status]}`}>{text.statuses[trip.status]}</span>}>
      <div className="row-list">
        <div className="row-item">
          <div className="row-text">
            <strong>{trip.plate ?? text.noVehicle} · TR-{trip.number}</strong>
            <small>{format.dateTime(trip.startedAt)}</small>
            <TripLines trip={trip} messages={messages} format={format} task={task} compact />
            {error ? <small className="notice tone-danger" role="alert">{error}</small> : null}
          </div>
          <button type="button" className="btn compact primary" onClick={() => (role === "driver" ? setEnding(true) : void endWorkerTrip())} disabled={pending} aria-busy={pending || undefined}>{endLabel}</button>
        </div>
      </div>
      <EndDriverTripDialog open={ending} trip={trip} task={task} locale={locale} messages={messages} onClose={() => setEnding(false)}
        onEnded={() => { setEnding(false); onEnded(task ? messages.driver.trips.endedTaskOpen : messages.driver.trips.ended); }} />
      {confirmNode}
    </Card>
  );
}
