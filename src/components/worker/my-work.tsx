"use client";

import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { fill, formatters } from "@/components/fleet/format";
import { groupByDay, taskTime, type TaskTypeOption, type WorkReport } from "@/features/work/model";
import { loadMoreOwnTasks } from "@/features/work/actions";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ActiveTaskAlone, startedHere } from "./active-task-alone";
import { useStartTaskDialog } from "./start-task-dialog";
import { useHoldRefresh, useTaskActions, WorkTaskRow } from "./work-task-row";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { useLocalReports } from "@/components/offline/use-local";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  /** The newest tasks; null: the list could not be loaded. */
  reports: WorkReport[] | null;
  /** True when older tasks exist than were loaded. */
  hasMore: boolean;
  /** All of the Worker's tasks; null: could not be counted. */
  total: number | null;
  generatedAt: string;
}>;

const NO_REPORTS: WorkReport[] = [];
const nextPage = (after: WorkReport | null) => (after ? loadMoreOwnTasks({ createdAt: after.createdAt, id: after.id }, true) : Promise.resolve({ ok: false } as const));

/** My work: every task of the Worker, grouped by the Saudi day it happened, with "+ Add new task" and finish for the task in progress. */
export function MyWork({ locale, messages, vehicles, participants, branches, taskTypes, reports, hasMore, total, generatedAt }: Props) {
  const copy = messages.monitor.myWork;
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes });
  const taskActions = useTaskActions(messages, addTask.show);
  const list = usePagedList({ initial: reports ?? NO_REPORTS, initialHasMore: hasMore, initialTotal: total, fetchPage: nextPage });
  const items = useLocalReports(list.items);
  useHoldRefresh(items);
  // A search result (`?work=`) shows that task, highlighted.
  const focusId = useFocusTarget("work", items);
  const format = formatters(locale);
  const days = reports ? groupByDay(items, Date.parse(generatedAt)) : null;
  const title = messages.navigation.fieldPages.work;
  const started = startedHere(items, list.items);
  const lock = started.length > 0 ? messages.operations.lock : null;

  return (
    <>
      <DashboardHeader title={lock?.title ?? title} description={lock?.description ?? copy.description} messages={messages} showControls={false} showHeaderImage={false} action={lock ? undefined : addTask.button} />

      {lock ? <ActiveTaskAlone reports={started} locale={locale} messages={messages} actions={taskActions} /> : <Card as="article" kind="page" title={copy.listTitle} description={copy.listDescription} actions={reports ? <span className="status sm tone-neutral">{fill(copy.count, { count: format.number(Math.max((total ?? 0) + items.length - list.items.length, items.length)) })}</span> : null}>{days === null ? (
          <p className="notice tone-warning" role="status">{messages.monitor.work.loadError}</p>
        ) : days.length === 0 ? (
          <p className="empty-state">{messages.monitor.work.empty}</p>
        ) : (
          <div id="my-work-list">
            {days.map((day, index) => (
              <section key={day.key} className="work-day" aria-labelledby={`work-day-${day.key}`}>
                <h3 id={`work-day-${day.key}`}>
                  {day.when === "earlier" ? format.date(taskTime(day.reports[0])) : copy.days[day.when]}
                  {/* The oldest day shown may go on in the next page: no count until it is complete. */}
                  {list.hasMore && index === days.length - 1 ? null : <small>{fill(copy.count, { count: format.number(day.reports.length) })}</small>}
                </h3>
                <div className="row-list">
                  {day.reports.map((report) => (
                    <WorkTaskRow key={report.id} report={report} locale={locale} messages={messages} actions={taskActions.actions(report)} focused={report.id === focusId} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}{list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} pending={list.pending} failed={list.failed} shown={format.number(items.length)} total={total === null ? undefined : format.number(total)} controls="my-work-list" /> : null}</Card>}
      {addTask.node}
      {taskActions.node}
    </>
  );
}
