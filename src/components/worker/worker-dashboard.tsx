"use client";

import type { ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import type { TaskTypeOption, WorkerDashboardData } from "@/features/work/model";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useStartTaskDialog } from "./start-task-dialog";
import { useTaskActions, WorkTaskRow } from "./work-task-row";
import { MyAssignmentsPanel } from "@/components/assignments/assignments";
import { countByStatus, type AssignedTask } from "@/features/assignments/model";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  /** null: the Worker's reports could not be loaded. */
  data: WorkerDashboardData | null;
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
 * Worker dashboard: six summary cards, "My tasks today", and "Tasks assigned
 * to me". "+ Add new task" starts a task; the task in progress is finished
 * (photos, inspection) or cancelled from its row, then goes to Follow-up review. Every figure comes
 * from the Worker's own `worker_work_reports` rows; "assigned" counts the
 * open tasks assigned from the branch page (إسناد مهمة); "due today" counts
 * those whose Admin-set due date falls today (Saudi time), with the overdue
 * ones in its note.
 */
export function WorkerDashboard({ locale, messages, vehicles, participants, branches, taskTypes, data, userId, assignments, due }: Props) {
  const copy = messages.monitor.workerDashboard;
  const roleName = messages.navigation.roles.worker;
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes });
  const taskActions = useTaskActions(messages);
  const format = formatters(locale);
  const n = (value: number) => format.number(value);
  const unavailable = <span aria-label={messages.common.unavailable}>—</span>;
  const assignedCounts = assignments ? countByStatus(assignments) : null;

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
        action={addTask.button}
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
        <article className="panel dashboard-capped">
          <header className="panel-head">
            <div className="panel-title"><h2>{copy.todayTitle}</h2><p>{copy.todayDescription}</p></div>
          </header>
          {data === null ? (
            <p className="notice tone-warning" role="status">{copy.loadError}</p>
          ) : data.today.length === 0 ? (
            <p className="empty-state">{copy.todayEmpty}</p>
          ) : (
            <div className="row-list">
              {data.today.map((report) => (
                <WorkTaskRow key={report.id} report={report} locale={locale} messages={messages} actions={taskActions.actions(report)} />
              ))}
            </div>
          )}
        </article>
        {assignments !== undefined ? (
          <MyAssignmentsPanel tasks={assignments} userId={userId} locale={locale} messages={messages} />
        ) : (
          <article className="panel">
            <header className="panel-head">
              <div className="panel-title"><h2>{copy.assignedTitle}</h2><p>{copy.assignedDescription}</p></div>
            </header>
            <div className="empty-state centered">
              <strong>{copy.assignedEmpty}</strong>
              <p>{copy.assignedNoSource}</p>
            </div>
          </article>
        )}

      </section>

      {addTask.node}
      {taskActions.node}
    </>
  );
}
