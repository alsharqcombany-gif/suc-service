import type { SystemRoleKey } from "../../lib/roles";
import { cardEscalation, supervisorDeadlines, type EscalationInput, type EscalationReason } from "../monitor/escalation";
import type { NotificationPriority } from "@/i18n/types";

/**
 * Role-specific alerts (pure, no I/O). User decision 2026-12-12: every role
 * gets its own alerts, staged so the people responsible hear about a problem
 * before it reaches the next level.
 *
 * Open maintenance cards follow the escalation in `monitor/escalation.ts`:
 *   - Maintenance Supervisor: a reminder 24 hours before becoming late, then
 *     "late"; then "escalated" if nobody acted. (Follow-up's "Request update"
 *     already sends the supervisor a direct notification, so the time spent
 *     waiting for the supervisor's answer is not repeated here.)
 *   - Follow-up Department: "request an update" (with the deadline) as soon
 *     as the supervisor is late, then "escalated".
 *   - Admin: "escalated" (supervisor and Follow-up both late), the highest
 *     priority alert.
 *
 * Assigned tasks (due date set by the Admin when assigning):
 *   - the person who assigned the task: started, completed, and late;
 *   - the responsible and backup person: late.
 */

/** Which card alerts a reader receives; null for none. The Developer sees the Admin's. */
export type CardAudience = "admin" | "followup" | "supervisor";

export function cardAudienceOf(role: SystemRoleKey | null): CardAudience | null {
  switch (role) {
    case "admin":
    case "developer":
      return "admin";
    case "followup":
      return "followup";
    case "supervisor":
      return "supervisor";
    default:
      return null;
  }
}

export type CardAlertKind = "due_soon" | "late" | "request_update" | "escalated";

export type CardAlert = Readonly<{
  kind: CardAlertKind;
  priority: NotificationPriority;
  /** When this stage began (epoch ms): the item's time, and part of its id so each stage is unread anew. */
  at: number;
  /** The next deadline in this stage, when there is one. */
  deadline: string | null;
  reason: EscalationReason | null;
}>;

/** The alert an open card raises for a reader, or null when it raises none. */
export function cardAlertFor(audience: CardAudience, input: EscalationInput, now: number): CardAlert | null {
  if (input.stage === "closed") return null;
  const state = cardEscalation(input, now);
  if (state.status === "escalated") {
    return { kind: "escalated", priority: "urgent", at: Date.parse(state.since), deadline: null, reason: state.reason };
  }
  switch (audience) {
    case "supervisor": {
      if (state.status === "awaiting_followup") return { kind: "late", priority: "urgent", at: Date.parse(state.lateSince), deadline: null, reason: null };
      if (state.status !== "on_track") return null;
      const { remindAt, lateAt } = supervisorDeadlines(input);
      return now >= remindAt ? { kind: "due_soon", priority: "normal", at: remindAt, deadline: new Date(lateAt).toISOString(), reason: null } : null;
    }
    case "followup":
      return state.status === "awaiting_followup"
        ? { kind: "request_update", priority: "urgent", at: Date.parse(state.lateSince), deadline: state.deadline, reason: null }
        : null;
    case "admin":
      return null;
  }
}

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
