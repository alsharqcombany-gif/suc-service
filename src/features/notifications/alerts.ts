import type { NotificationPriority } from "@/i18n/types";

/**
 * Assigned-task alerts (pure, no I/O). User decision 2026-12-12 (due date set
 * by the Admin when assigning):
 *   - the person who assigned the task: started, completed, and late;
 *   - the responsible and backup person: late.
 * Maintenance card alerts are delay records since 2026-12-13 (see
 * `features/delays/model.ts` and the database monitor).
 */

export type TaskAlertKind = "started" | "completed" | "late";

export type TaskAlertInput = Readonly<{
  status: "new" | "in_progress" | "completed";
  createdBy: string;
  assigneeId: string;
  backupId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  dueAt: string | null;
}>;

export type TaskAlert = Readonly<{ kind: TaskAlertKind; priority: NotificationPriority; at: number }>;

/** Whether an assigned task is past its due date and not completed. */
export function isTaskLate(task: Pick<TaskAlertInput, "status" | "dueAt">, now: number): boolean {
  return task.status !== "completed" && task.dueAt !== null && Date.parse(task.dueAt) <= now;
}

/**
 * The alerts an assigned task raises for a reader. `since`: events (start,
 * completion) older than this are no longer shown; a late task is shown for
 * as long as it stays open. A person never gets an alert about their own step.
 */
export function taskAlertsFor(readerId: string, task: TaskAlertInput, now: number, since: number): TaskAlert[] {
  const alerts: TaskAlert[] = [];
  const assigner = task.createdBy === readerId;
  const doer = task.assigneeId === readerId || task.backupId === readerId;
  const recent = (value: string | null) => value !== null && Date.parse(value) >= since && Date.parse(value) <= now;
  if (assigner && !doer) {
    if (recent(task.startedAt)) alerts.push({ kind: "started", priority: "normal", at: Date.parse(task.startedAt!) });
    if (recent(task.completedAt)) alerts.push({ kind: "completed", priority: "normal", at: Date.parse(task.completedAt!) });
  }
  if ((assigner || doer) && isTaskLate(task, now)) alerts.push({ kind: "late", priority: "urgent", at: Date.parse(task.dueAt!) });
  return alerts;
}
