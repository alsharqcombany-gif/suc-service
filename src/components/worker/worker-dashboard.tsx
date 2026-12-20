"use client";

import type { ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import type { TaskTypeOption, WorkerDashboardData } from "@/features/work/model";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useStartTaskDialog } from "./start-task-dialog";
import { useHoldRefresh, useTaskActions, WorkTaskRow } from "./work-task-row";
import { useAddNote } from "@/components/notes/add-note";
import { useFocusTarget } from "@/components/layout/focus-target";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { countByStatus, type AssignedTask } from "@/features/assignments/model";
import { loadMoreOwnTasks } from "@/features/work/actions";
import type { WorkReport } from "@/features/work/model";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { Card } from "@/components/layout/card";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  /** null: the Worker's reports could not be loaded. */
  data: WorkerDashboardData | null;
  /** First page of the Worker's own tasks, newest first (the "My work" list); null: could not be loaded. */
  tasks: Readonly<{ reports: WorkReport[]; hasMore: boolean }> | null;
  userId: string;
  /** Tasks assigned from the branch page; null: could not be loaded; undefined: this viewer cannot receive tasks. */
  assignments?: AssignedTask[] | null;
  /** Open assigned tasks due today and past due (server time); null when the assignments could not be loaded. */
  due?: Readonly<{ dueToday: number; overdue: number }> | null;
  /** "My status" (available, on shift); omitted for accounts without one (Car Wash). */
  shiftCard?: ReactNode;
}>;

function Dots() {
  return <span className="dots" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>;
}

/**
 * Worker dashboard: six summary cards, "My tasks" (the Worker's own tasks,
 * newest first, the same list as "My work", loaded page by page), and "Tasks
 * assigned to me". "+ Add new task" starts a task, "Add note" beside it keeps a personal note; the task in progress is finished
 * (photos, inspection) or cancelled from its row, then goes to Follow-up review. Every figure comes
 * from the Worker's own `worker_work_reports` rows; "assigned" counts the
 * open tasks assigned from the branch page (إسناد مهمة); "due today" counts
 * those whose Admin-set due date falls today (Saudi time), with the overdue
 * ones in its note.
 */
const NO_TASKS: WorkReport[] = [];
// The first page comes with the dashboard; the hook asks only for the pages after it.
const nextOwnTasks = (after: WorkReport | null) => (after ? loadMoreOwnTasks({ createdAt: after.createdAt, id: after.id }) : Promise.resolve({ ok: false } as const));

export function WorkerDashboard({ locale, messages, vehicles, participants, branches, taskTypes, data, tasks, userId, assignments, due, shiftCard = null }: Props) {
  const copy = messages.monitor.workerDashboard;
  const roleName = messages.navigation.roles.worker;
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes });
  const addNote = useAddNote({ locale, messages });
  const taskActions = useTaskActions(messages, addTask.show);
  const format = formatters(locale);
  const n = (value: number) => format.number(value);
  const unavailable = <span aria-label={messages.common.unavailable}>—</span>;
  const assignedCounts = assignments ? countByStatus(assignments) : null;
  const ownTasks = usePagedList({ initial: tasks?.reports ?? NO_TASKS, initialHasMore: tasks?.hasMore ?? false, fetchPage: nextOwnTasks });
  useHoldRefresh(ownTasks.items);
  // A direct link (`?work=`, from the decision on a hold request) shows that task, highlighted.
  const focusId = useFocusTarget("work", ownTasks.items);

  const metrics: { key: string; label: string; value: ReactNode; note: string }[] = [
    {
      key: "assigned",
      label: copy.metrics.assigned,
      value: assignedCounts ? n(assignedCounts.new + assignedCounts.in_progress) : unavailable,
      note: assignedCounts ? fill(messages.assignments.openNote, { new: n(assignedCounts.new), inProgress: n(assignedCounts.in_progress) }) : copy.notes.noSource,
    },
    { key: "due", label: copy.metrics.dueToday, value: due ? n(due.dueToday) : unavailable, note: due ? fill(copy.notes.overdue, { count: n(due.overdue) }) : copy.notes.noSource },
    { key: "completed", label: copy.metrics.completedToday, value: data ? n(data.completedToday) : unavailable, note: copy.notes.completedToday },
    { key: "pending", label: copy.metrics.pending, value: data ? n(data.counts.pending) : unavailable, note: copy.notes.pending },
    { key: "approved", label: copy.metrics.approved, value: data ? n(data.counts.approved) : unavailable, note: data ? fill(copy.notes.approved, { rejected: n(data.counts.rejected) }) : "" },
    { key: "minutes", label: copy.metrics.minutesToday, value: data ? n(data.minutesToday) : unavailable, note: copy.notes.minutesToday },
  ];

  return (
    <>
      <DashboardHeader
        title={roleName}
        description={messages.roleDashboards.worker.description}
        messages={messages}
        showControls={false}
        compact={false}
        action={<>{addNote.button}{addTask.button}</>}
      />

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
        {shiftCard}
        <Card as="article" titleId="worker-tasks-title" title={copy.tasksTitle} description={copy.tasksDescription} aria-labelledby="worker-tasks-title">{tasks === null ? (
            <p className="notice tone-warning" role="status">{copy.loadError}</p>
          ) : ownTasks.items.length === 0 ? (
            <p className="empty-state">{messages.monitor.work.empty}</p>
          ) : (
            <>
              <div className="row-list" id="worker-tasks-list">
                {ownTasks.items.map((report) => (
                  <WorkTaskRow key={report.id} report={report} locale={locale} messages={messages} actions={taskActions.actions(report)} focused={report.id === focusId} />
                ))}
              </div>
              {ownTasks.hasMore ? <LoadMoreButton messages={messages} onClick={ownTasks.more} fit={ownTasks.fit} pending={ownTasks.pending} failed={ownTasks.failed} controls="worker-tasks-list" /> : null}
            </>
          )}</Card>
        {assignments !== undefined ? (
          <MyAssignmentsPanel tasks={assignments} userId={userId} locale={locale} messages={messages} />
        ) : (
          <Card as="article" title={copy.assignedTitle} description={copy.assignedDescription}><div className="empty-state centered">
              <strong>{copy.assignedEmpty}</strong>
              <p>{copy.assignedNoSource}</p>
            </div></Card>
        )}

      </section>

      {addTask.node}
      {addNote.node}
      {taskActions.node}
    </>
  );
}
