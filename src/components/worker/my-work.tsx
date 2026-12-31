"use client";

import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LoadMoreButton, usePagedList } from "@/components/layout/load-more";
import { fill, formatters } from "@/components/fleet/format";
import { useTripList } from "@/components/fleet/trip-list";
import { groupByDay, type TakenTask, type TaskTypeOption, type WorkReport } from "@/features/work/model";
import { workTimeline } from "@/features/work/timeline";
import { loadMoreOwnTasks } from "@/features/work/actions";
import { TRIP_PAGE_SIZE } from "@/features/trips/model";
import type { MyTripsData } from "@/features/trips/server";
import type { BranchChoice, ParticipantChoice, VehicleChoice } from "@/features/work/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ActiveTaskAlone, startedHere } from "./active-task-alone";
import { useStartTaskDialog } from "./start-task-dialog";
import { useHoldRefresh, useTaskActions, WorkTaskRow } from "./work-task-row";
import { useOwnTrip, WorkTripRow } from "./work-trips";
import { Card } from "@/components/layout/card";
import { useFocusTarget } from "@/components/layout/focus-target";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { useLocalReports, useLocalTrips } from "@/components/offline/use-local";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  vehicles: VehicleChoice[] | null;
  participants: ParticipantChoice[] | null;
  branches: BranchChoice[] | null;
  taskTypes: TaskTypeOption[] | null;
  taken: TakenTask[] | null;
  /** The newest tasks; null: the list could not be loaded. */
  reports: WorkReport[] | null;
  /** True when older tasks exist than were loaded. */
  hasMore: boolean;
  /** All of the Worker's tasks; null: could not be counted. */
  total: number | null;
  /** The person's own trips, listed among the tasks; null: could not be loaded; undefined: a role without trips (Car Wash). */
  trips: MyTripsData | null | undefined;
  generatedAt: string;
}>;

const NO_REPORTS: WorkReport[] = [];
/** The state of an open trip changes on the way; the page is read again this often meanwhile. */
const TRIP_REFRESH_MS = 30_000;
const nextPage = (after: WorkReport | null) => (after ? loadMoreOwnTasks({ createdAt: after.createdAt, id: after.id }, true) : Promise.resolve({ ok: false } as const));

/** My work: every task and trip of the Worker, grouped by the Saudi day it happened, with "+ Add new task" and finish for the task or trip in progress. */
export function MyWork({ locale, messages, vehicles, participants, branches, taskTypes, taken, reports, hasMore, total, trips: serverTrips, generatedAt }: Props) {
  const copy = messages.monitor.myWork;
  const withTrips = serverTrips !== undefined;
  const text = withTrips ? { ...copy, ...messages.monitor.workerTrips, count: copy.count } : { ...copy, empty: messages.monitor.work.empty };
  const addTask = useStartTaskDialog({ locale, messages, vehicles, participants, branches, taskTypes, taken });
  const taskActions = useTaskActions(messages, addTask.show);
  const tasks = usePagedList({ initial: reports ?? NO_REPORTS, initialHasMore: hasMore, initialTotal: total, fetchPage: nextPage });
  const items = useLocalReports(tasks.items);
  const trips = useLocalTrips(serverTrips ?? null);
  const tripList = useTripList(trips, TRIP_PAGE_SIZE);
  const ownTrip = useOwnTrip(messages, trips);
  useHoldRefresh(items);
  // Reading the page again starts the tasks from their first page: not while the person has gone further down.
  useSafeRefresh(TRIP_REFRESH_MS, { enabled: Boolean(trips?.activeTripId) && tasks.items.length <= (reports?.length ?? 0), live: false });
  // A search result (`?work=`, `?trip=`) shows that task or trip, highlighted.
  const workId = useFocusTarget("work", items);
  const tripId = useFocusTarget("trip", tripList.items);
  const format = formatters(locale);
  const { entries, next } = workTimeline({ items, hasMore: tasks.hasMore }, tripList, generatedAt, [workId, tripId]);
  const days = groupByDay(entries, Date.parse(generatedAt), (entry) => entry.at);
  const older = next === "work" ? tasks : tripList;
  const title = messages.navigation.fieldPages.work;
  const started = startedHere(items, tasks.items);
  const lock = started.length > 0 ? messages.operations.lock : null;

  /** "3 tasks · 1 trip"; a kind there is none of is not named, unless there is nothing at all. */
  const counted = (taskCount: number, tripCount: number) => [
    taskCount > 0 || tripCount === 0 ? fill(copy.count, { count: format.number(taskCount) }) : null,
    tripCount > 0 ? fill(messages.monitor.workerTrips.count, { count: format.number(tripCount) }) : null,
  ].filter(Boolean).join(" · ");
  const taskTotal = Math.max((total ?? 0) + items.length - tasks.items.length, items.length);
  const tripTotal = trips ? trips.ended + trips.open.length : 0;

  return (
    <>
      <DashboardHeader title={lock?.title ?? title} description={lock?.description ?? text.description} messages={messages} showControls={false} showHeaderImage={false} action={lock ? undefined : addTask.button} />

      {lock ? <ActiveTaskAlone reports={started} locale={locale} messages={messages} actions={taskActions} /> : <Card as="article" kind="page" title={text.listTitle} description={text.listDescription} actions={reports ? <span className="status sm tone-neutral">{counted(taskTotal, tripTotal)}</span> : null}>
        {reports ? null : <p className="notice tone-warning" role="status">{messages.monitor.work.loadError}</p>}
        {serverTrips === null ? <p className="notice tone-warning" role="status">{messages.monitor.workerTrips.loadError}</p> : null}
        {days.length > 0 ? (
          <div id="my-work-list">
            {days.map((day, index) => (
              <section key={day.key} className="work-day" aria-labelledby={`work-day-${day.key}`}>
                <h3 id={`work-day-${day.key}`}>
                  {day.when === "earlier" ? format.date(day.items[0].at) : copy.days[day.when]}
                  {/* The oldest day shown may go on in the next page: no count until it is complete. */}
                  {next && index === days.length - 1 ? null : <small>{counted(day.items.filter((entry) => entry.kind === "work").length, day.items.filter((entry) => entry.kind === "trip").length)}</small>}
                </h3>
                <div className="row-list">
                  {day.items.map((entry) => entry.kind === "work"
                    ? <WorkTaskRow key={entry.id} report={entry.report} locale={locale} messages={messages} actions={taskActions.actions(entry.report)} focused={entry.id === workId} />
                    : <WorkTripRow key={entry.id} trip={entry.trip} locale={locale} messages={messages} action={ownTrip.action(entry.trip)} focused={entry.id === tripId} />)}
                </div>
              </section>
            ))}
          </div>
        ) : reports && serverTrips !== null ? <p className="empty-state">{text.empty}</p> : null}
        {next ? <LoadMoreButton messages={messages} onClick={older.more} pending={older.pending} failed={older.failed} shown={format.number(entries.length)} total={total === null || !reports || serverTrips === null ? undefined : format.number(taskTotal + tripTotal)} controls="my-work-list" /> : null}</Card>}
      {addTask.node}
      {taskActions.node}
      {ownTrip.node}
    </>
  );
}
