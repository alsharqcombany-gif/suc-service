"use client";

import { STAGE_TONE } from "@/components/assignments/assignments";
import { fill, formatters } from "@/components/fleet/format";
import { Card } from "@/components/layout/card";
import { DASHBOARD_PAGE_SIZE, LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { useSafeRefresh } from "@/components/layout/use-safe-refresh";
import { taskStage, type AssignedTask } from "@/features/assignments/model";
import { isTaskLate } from "@/features/notifications/alerts";
import { taskTypeName } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

const REFRESH_MS = 30_000;

/**
 * Driver profile › the Driver's assigned tasks (Applications Department, 2026-12-23), read only: the
 * Admin or a Maintenance Supervisor assigns them and the Driver moves them. `tasks` null: not loaded.
 */
export function DriverTasksCard({ locale, messages, driverId, tasks, generatedAt }: Readonly<{
  locale: Locale; messages: Messages; driverId: string; tasks: readonly AssignedTask[] | null; generatedAt: string;
}>) {
  const tx = useContentText();
  const copy = messages.applications.profile;
  const text = messages.assignments;
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const page = useLoadMore(tasks ?? [], DASHBOARD_PAGE_SIZE, driverId);
  // Task changes are announced to the Admin and the people on the task, not to this department: read on a timer.
  useSafeRefresh(REFRESH_MS, { live: false });

  return (
    <Card as="article" span titleId="driver-tasks-title" title={copy.tasksTitle} description={copy.tasksDescription} aria-labelledby="driver-tasks-title">
      {tasks === null ? <p className="notice tone-warning" role="status">{copy.tasksError}</p>
        : tasks.length === 0 ? <p className="empty-state">{copy.noTasks}</p> : (
        <>
          <div className="row-list" id="driver-tasks-list">
            {page.visible.map((task) => {
              const stage = taskStage(task, now);
              const about = [
                task.taskType ? tx(taskTypeName(task.taskType, task.taskTypeNames, locale, messages.monitor.taskTypes)) : text.noType,
                task.plate ? fill(text.mine.vehicle, { plate: task.plate }) : null,
                task.cardNumber !== null ? fill(text.mine.card, { number: String(task.cardNumber) }) : null,
              ].filter(Boolean).join(" · ");
              const when = task.completedAt ? fill(task.autoClosed ? text.autoClosedAt : text.completedAt, { time: format.dateTime(task.completedAt) })
                : task.startedAt ? fill(text.startedAt, { time: format.dateTime(task.startedAt) })
                  : fill(text.assignedAt, { time: format.dateTime(task.createdAt) });
              const due = task.dueAt && task.status !== "completed" ? fill(text.dueAt, { time: format.dateTime(task.dueAt) }) : null;
              return (
                <div className="row-item" key={task.id}>
                  <div className="row-text">
                    <strong><bdi>{tx(task.description)}</bdi></strong>
                    <small>{about}</small>
                    <small>{[when, due].filter(Boolean).join(" · ")}</small>
                    {task.backupId === driverId ? <small>{fill(copy.taskAsBackup, { name: task.assignee })}</small> : null}
                  </div>
                  <span className="assignment-actions">
                    {isTaskLate(task, now) ? <span className="status sm tone-danger">{text.overdue}</span> : null}
                    <span className={`status sm ${STAGE_TONE[stage]}`}>{text.stages[stage]}</span>
                  </span>
                </div>
              );
            })}
          </div>
          {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={format.number(page.visible.length)} total={format.number(tasks.length)} controls="driver-tasks-list" /> : null}
        </>
      )}
    </Card>
  );
}
