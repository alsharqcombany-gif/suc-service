"use client";

import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { groupByDay, taskTime, type TaskTypeOption, type WorkReport } from "@/features/work/model";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useStartTaskDialog } from "./start-task-dialog";
import { useHoldRefresh, useTaskActions, WorkTaskRow } from "./work-task-row";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  /** null: the list could not be loaded. */
  reports: WorkReport[] | null;
  /** True when more reports exist than were loaded. */
  truncated: boolean;
  generatedAt: string;
}>;

/** My work: every task of the Worker, grouped by the Saudi day it happened, with "+ Add new task" and finish for the task in progress. */
export function MyWork({ locale, messages, vehicles, participants, branches, taskTypes, reports, truncated, generatedAt }: Props) {
  const copy = messages.monitor.myWork;
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes });
  const taskActions = useTaskActions(messages, addTask.show);
  useHoldRefresh(reports ?? []);
  // A search result (`?work=`) shows that task, highlighted.
  const focusId = useFocusTarget("work", reports);
  const format = formatters(locale);
  const days = reports ? groupByDay(reports, Date.parse(generatedAt)) : null;
  const title = messages.navigation.fieldPages.work;

  return (
    <>
      <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} action={addTask.button} />

      <Card as="article" kind="page" title={copy.listTitle} description={copy.listDescription} actions={reports ? <span className="status sm tone-neutral">{fill(copy.count, { count: format.number(reports.length) })}</span> : null}>{days === null ? (
          <p className="notice tone-warning" role="status">{messages.monitor.work.loadError}</p>
        ) : days.length === 0 ? (
          <p className="empty-state">{messages.monitor.work.empty}</p>
        ) : (
          <div>
            {days.map((day) => (
              <section key={day.key} className="work-day" aria-labelledby={`work-day-${day.key}`}>
                <h3 id={`work-day-${day.key}`}>
                  {day.when === "earlier" ? format.date(taskTime(day.reports[0])) : copy.days[day.when]}
                  <small>{fill(copy.count, { count: format.number(day.reports.length) })}</small>
                </h3>
                <div className="row-list">
                  {day.reports.map((report) => (
                    <WorkTaskRow key={report.id} report={report} locale={locale} messages={messages} actions={taskActions.actions(report)} focused={report.id === focusId} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}{truncated ? <p className="field-hint fleet-panel-body">{copy.truncated}</p> : null}</Card>
      {addTask.node}
      {taskActions.node}
    </>
  );
}
