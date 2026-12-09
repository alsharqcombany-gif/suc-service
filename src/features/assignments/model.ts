import { isTaskTypeKey, type TaskType, type TaskTypeNames } from "../work/model";

/**
 * Tasks the Admin assigns from the branch page (إسناد مهمة). User decisions
 * 2026-12-09: a description (required), an optional task type, the
 * responsible person (required) and an optional backup person, both members
 * of the branch team (Maintenance Supervisor, Worker, or Driver); three
 * statuses new → in_progress → completed, moved forward by the responsible or
 * backup person; shown on their dashboard and as a notification. Schema:
 * migration 20261209180000.
 */

export const ASSIGNMENT_STATUSES = ["new", "in_progress", "completed"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/** Roles that can receive an assigned task. */
export const ASSIGNABLE_ROLES = ["supervisor", "worker", "driver"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const DESCRIPTION_MIN = 2;
export const DESCRIPTION_MAX = 1000;

export type AssignmentError = "invalidDescription" | "invalidTaskType" | "invalidAssignee" | "invalidBackup" | "notTeamMember" | "notFound" | "notAllowed" | "alreadyMoved" | "forbidden" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssignmentInput = Readonly<{ branchId: string; assigneeId: string; backupId: string | null; taskType: TaskType | null; description: string }>;

/** Validates the assign form; whether both people are on the branch team is checked by the server. */
export function parseAssignmentInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: AssignmentInput } | { ok: false; error: AssignmentError } {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const branchId = text(raw.branchId).toLowerCase();
  if (!UUID.test(branchId)) return { ok: false, error: "notTeamMember" };
  const assigneeId = text(raw.assigneeId).toLowerCase();
  if (!UUID.test(assigneeId)) return { ok: false, error: "invalidAssignee" };
  const backupRaw = text(raw.backupId).toLowerCase();
  if (backupRaw && (!UUID.test(backupRaw) || backupRaw === assigneeId)) return { ok: false, error: "invalidBackup" };
  const typeRaw = text(raw.taskType);
  if (typeRaw && !isTaskTypeKey(typeRaw)) return { ok: false, error: "invalidTaskType" };
  const description = text(raw.description).replace(/[ \t]+/g, " ");
  if (description.length < DESCRIPTION_MIN || description.length > DESCRIPTION_MAX) return { ok: false, error: "invalidDescription" };
  return { ok: true, value: { branchId, assigneeId, backupId: backupRaw || null, taskType: typeRaw || null, description } };
}

/** The next status, or null when the task is completed. */
export function nextStatus(status: AssignmentStatus): AssignmentStatus | null {
  return status === "new" ? "in_progress" : status === "in_progress" ? "completed" : null;
}

/** Whether a person may move the task forward: only its responsible or backup person, and not once completed. */
export function canAdvance(task: Pick<AssignedTask, "assigneeId" | "backupId" | "status">, userId: string): boolean {
  return nextStatus(task.status) !== null && (task.assigneeId === userId || task.backupId === userId);
}

export type AssignedTask = Readonly<{
  id: string;
  branchId: string;
  branch: string | null;
  taskType: TaskType | null;
  /** Names of an added type as they were when the task was assigned; null for built-in types. */
  taskTypeNames: TaskTypeNames | null;
  description: string;
  assigneeId: string;
  assignee: string;
  backupId: string | null;
  backup: string | null;
  status: AssignmentStatus;
  createdBy: string;
  createdAt: string;
  startedAt: string | null;
  startedBy: string | null;
  completedAt: string | null;
  completedBy: string | null;
}>;

/** Open tasks first (new, then in progress), each oldest first; completed tasks after, newest first. */
export function sortAssignments(tasks: readonly AssignedTask[]): AssignedTask[] {
  const rank = (status: AssignmentStatus) => ASSIGNMENT_STATUSES.indexOf(status);
  return [...tasks].sort((a, b) => {
    if (a.status === "completed" || b.status === "completed") {
      if (a.status !== b.status) return a.status === "completed" ? 1 : -1;
      return Date.parse(b.completedAt ?? b.createdAt) - Date.parse(a.completedAt ?? a.createdAt);
    }
    return rank(a.status) - rank(b.status) || Date.parse(a.createdAt) - Date.parse(b.createdAt);
  });
}

export function countByStatus(tasks: readonly AssignedTask[]): Record<AssignmentStatus, number> {
  const counts = { new: 0, in_progress: 0, completed: 0 };
  for (const task of tasks) counts[task.status] += 1;
  return counts;
}
