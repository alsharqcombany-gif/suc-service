import type { NotificationPriority } from "@/i18n/types";

/**
 * Assigned-task alerts (pure, no I/O). User decision 2026-12-12 (due date set
 * by the Admin when assigning):
 *   - the person who assigned the task: started, completed, and late;
 *   - the responsible and backup person: late.
 * User request 2026-12-20 (a Worker or Driver must accept a task within 10 minutes):
 *   - the person being asked: the offer, urgent, until they accept or it goes to someone else;
 *   - each person who did not accept in time: that the task moved on (`missedOfferAlert`).
 * User request 2026-12-22 (a heads-up before a task the Admin scheduled), for the
 * responsible and backup person, REMINDER_LEAD_MS ahead:
 *   - `dueSoon`: an open task's due time is near (until it is due; then `late`);
 *   - `startsSoon`: a task starts at `startsAt`: the start time the Admin set (2026-12-22),
 *     or, without one, the shift a waiting task is offered in (the backup person is not told).
 * User request 2026-12-29 (a task closes by itself after three times its time): the person who assigned it and the one
 * who started it are told so (`autoClosed`), in place of "completed".
 * Maintenance card alerts are delay records since 2026-12-13 (see
 * `features/delays/model.ts` and the database monitor).
 */

export type TaskAlertKind = "started" | "completed" | "late" | "offer" | "missed" | "dueSoon" | "startsSoon" | "autoClosed";

export type TaskAlertInput = Readonly<{
  status: "new" | "in_progress" | "completed";
  createdBy: string;
  assigneeId: string;
  backupId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** Closed by the system, and who had started it. */
  autoClosed?: boolean;
  startedBy?: string | null;
  dueAt: string | null;
  acceptBy: string | null;
  acceptedAt: string | null;
  createdAt: string;
  /** When a new task starts for the responsible person: its start time, or the shift it waits for (null: neither). */
  startsAt: string | null;
}>;

/** How long before a scheduled time the person is reminded. */
export const REMINDER_LEAD_MS = 30 * 60_000;

/** Time to accept (the database's limit): an offer began this long before its deadline. */
export const OFFER_MS = 10 * 60_000;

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
    if (recent(task.completedAt) && !task.autoClosed) alerts.push({ kind: "completed", priority: "normal", at: Date.parse(task.completedAt!) });
  }
  if (task.autoClosed && (assigner || task.startedBy === readerId) && recent(task.completedAt)) alerts.push({ kind: "autoClosed", priority: "normal", at: Date.parse(task.completedAt!) });
  if (task.status === "new" && task.assigneeId === readerId && task.acceptBy !== null) {
    // Kept (as normal) once accepted: it is also how the person first heard of the task.
    const at = Date.parse(task.acceptBy) - OFFER_MS;
    if (at >= since || task.acceptedAt === null) alerts.push({ kind: "offer", priority: task.acceptedAt === null ? "urgent" : "normal", at });
  }
  if ((assigner || doer) && isTaskLate(task, now)) alerts.push({ kind: "late", priority: "urgent", at: Date.parse(task.dueAt!) });
  // A reminder is dated when it became due, never before the task existed (a task assigned less than the lead ahead).
  const remindAt = (value: string) => Math.max(Date.parse(value) - REMINDER_LEAD_MS, Date.parse(task.createdAt));
  if (doer && task.status !== "completed" && task.dueAt !== null && !isTaskLate(task, now) && remindAt(task.dueAt) <= now) {
    alerts.push({ kind: "dueSoon", priority: "normal", at: remindAt(task.dueAt) });
  }
  if (task.assigneeId === readerId && task.status === "new" && task.startsAt !== null && Date.parse(task.startsAt) > now && remindAt(task.startsAt) <= now) {
    alerts.push({ kind: "startsSoon", priority: "normal", at: remindAt(task.startsAt) });
  }
  return alerts;
}
