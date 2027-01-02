"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import type { TakenTask, TaskTypeOption, WorkerDashboardData } from "@/features/work/model";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useStartTaskDialog } from "./start-task-dialog";
import { useHoldRefresh, useTaskActions, WorkTaskRow } from "./work-task-row";
import { useFocusTarget } from "@/components/layout/focus-target";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { countByStatus, type AssignedTask } from "@/features/assignments/model";
import { loadMoreOwnTasks } from "@/features/work/actions";
import type { WorkReport } from "@/features/work/model";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { Card } from "@/components/layout/card";
import { useLocalAssignments, useLocalReports } from "@/components/offline/use-local";
import { showTaskDone, TaskDonePopup } from "@/components/dashboard/task-done";
import { PlusIcon } from "@/components/fleet/modal-icons";
import { ActiveTaskAlone, startedHere } from "./active-task-alone";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  taken: TakenTask[] | null;
  /** null: the Worker's reports could not be loaded. */
  data: WorkerDashboardData | null;
  /** First page of the Worker's own tasks, newest first (the "My work" list); null: could not be loaded. */
  tasks: Readonly<{ reports: WorkReport[]; hasMore: boolean }> | null;
  userId: string;
  /** Tasks assigned from the branch page; null: could not be loaded; undefined: this viewer cannot receive tasks. */
  assignments?: AssignedTask[] | null;
  /** Open assigned tasks due today and past due (server time); null when the assignments could not be loaded. */
  due?: Readonly<{ dueToday: number; overdue: number }> | null;
}>;

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

/**
 * Worker dashboard: six summary cards, "My tasks" (the Worker's own tasks,
 * newest first, the same list as "My work", loaded page by page), and "Tasks
 * assigned to me". "+ Add new task" starts a task; the task in progress is finished
 * (photos, inspection) or cancelled from its row, then goes to Follow-up review. Every figure comes
 * from the Worker's own `worker_work_reports` rows; "assigned" counts the
 * open tasks assigned from the branch page (إسناد مهمة); "due today" counts
 * those whose Admin-set due date falls today (Saudi time), with the overdue
 * ones in its note.
 */
const NO_TASKS: WorkReport[] = [];
// The first page comes with the dashboard; the hook asks only for the pages after it.
const nextOwnTasks = (after: WorkReport | null) => (after ? loadMoreOwnTasks({ createdAt: after.createdAt, id: after.id }) : Promise.resolve({ ok: false } as const));

export function WorkerDashboard({ locale, messages, vehicles, participants, branches, taskTypes, taken, data, tasks, userId, assignments: serverAssignments, due }: Props) {
  const copy = messages.monitor.workerDashboard;
  const roleName = messages.navigation.roles.worker;
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes, taken });
  const taskActions = useTaskActions(messages, addTask.show);
  const format = formatters(locale);
  const n = (value: number) => format.number(value);
  const unavailable = <span aria-label={messages.common.unavailable}>—</span>;
  const assignments = useLocalAssignments(serverAssignments);
  const assignedCounts = assignments ? countByStatus(assignments) : null;
  const ownTasks = usePagedList({ initial: tasks?.reports ?? NO_TASKS, initialHasMore: tasks?.hasMore ?? false, fetchPage: nextOwnTasks });
  const items = useLocalReports(ownTasks.items);
  // Started on this device without a connection: the server does not show the active-task page yet, so its card is here, alone as on that page.
  const started = startedHere(items, ownTasks.items);
  // Finished before the server's page of it came: the same word as there. A start the server refuses is gone from the list, not finished.
  const startedIds = useRef<readonly string[]>([]);
  useEffect(() => {
    if (items.some((report) => startedIds.current.includes(report.id) && (report.status === "pending" || report.status === "recorded"))) showTaskDone(true);
    startedIds.current = started.map((report) => report.id);
  }, [items, started]);
  useHoldRefresh(items);
  // A direct link (`?work=`, from the decision on a hold request) shows that task, highlighted.
  const focusId = useFocusTarget("work", items);

  const metrics: { key: string; label: string; value: ReactNode; note: string }[] = [
    // Only for who can be assigned tasks (Car Wash cannot: the cards said "could not load", QA 2026-12-24).
    ...(assignments === undefined ? [] : [{
      key: "assigned",
      label: copy.metrics.assigned,
      value: assignedCounts ? n(assignedCounts.new + assignedCounts.in_progress) : unavailable,
      note: assignedCounts ? fill(messages.assignments.openNote, { new: n(assignedCounts.new), inProgress: n(assignedCounts.in_progress) }) : copy.notes.noSource,
    },
    { key: "due", label: copy.metrics.dueToday, value: due ? n(due.dueToday) : unavailable, note: due ? fill(copy.notes.overdue, { count: n(due.overdue) }) : copy.notes.noSource }]),
    { key: "completed", label: copy.metrics.completedToday, value: data ? n(data.completedToday) : unavailable, note: copy.notes.completedToday },
    { key: "pending", label: copy.metrics.pending, value: data ? n(data.counts.pending) : unavailable, note: copy.notes.pending },
    { key: "approved", label: copy.metrics.approved, value: data ? n(data.counts.approved) : unavailable, note: data ? fill(copy.notes.approved, { rejected: n(data.counts.rejected) }) : "" },
    { key: "minutes", label: copy.metrics.minutesToday, value: data ? n(data.minutesToday) : unavailable, note: copy.notes.minutesToday },
  ];

  // The page of an active task, from the first moment: the server shows the same one as soon as it has the task.
  const lock = started.length > 0;

  return (
    <>
      {lock ? null : <DashboardHeader
        title={roleName}
        description={messages.roleDashboards.worker.description}
        messages={messages}
        showControls={false}
        action={addTask.button}
      />}

      {lock ? (
        <ActiveTaskAlone reports={started} locale={locale} messages={messages} actions={taskActions} taskTypes={taskTypes} />
      ) : <>
      <section className="metrics" aria-label={copy.metricsLabel}>
        {metrics.map((metric) => (
          <article className="metric" key={metric.key}>
            <div className="metric-head"><span>{metric.label}</span><Dots /></div>
            <div className="metric-bottom">
              <span className="metric-note">{metric.note}</span>
              <strong className="metric-value">{metric.value}</strong>
            </div>
          </article>
        ))}
      </section>

      <section className="content-grid" aria-label={roleName}>
        <Card as="article" titleId="worker-tasks-title" title={copy.tasksTitle} description={copy.tasksDescription} aria-labelledby="worker-tasks-title">{tasks === null ? (
            <p className="notice tone-warning" role="status">{copy.loadError}</p>
          ) : items.length === 0 ? (
            <p className="empty-state">{messages.monitor.work.empty}</p>
          ) : (
            <>
              <div className="row-list" id="worker-tasks-list">
                {items.map((report) => (
                  <WorkTaskRow key={report.id} report={report} locale={locale} messages={messages} actions={taskActions.actions(report)} focused={report.id === focusId} />
                ))}
              </div>
              {ownTasks.hasMore ? <LoadMoreButton messages={messages} onClick={ownTasks.more} fit={ownTasks.fit} pending={ownTasks.pending} failed={ownTasks.failed} controls="worker-tasks-list" /> : null}
            </>
          )}</Card>
        {serverAssignments !== undefined ? (
          <MyAssignmentsPanel tasks={serverAssignments} userId={userId} locale={locale} messages={messages} />
        ) : (
          <Card as="article" title={copy.assignedTitle} description={copy.assignedDescription}><div className="empty-state centered">
              <strong>{copy.assignedEmpty}</strong>
              <p>{copy.assignedNoSource}</p>
            </div></Card>
        )}

      </section>
      </>}

      {/* Always in the same place: a start the server refuses returns to the open form with everything in it. */}
      <TaskDonePopup messages={messages} action={addTask.button ? <button type="button" className="btn primary" onClick={() => { showTaskDone(false); addTask.show(); }}><PlusIcon />{copy.addTask}</button> : null} />
      {addTask.node}
      {taskActions.node}
    </>
  );
}
