import { isTaskTypeKey, type TaskType, type TaskTypeNames } from "../work/model";
import { parseLocalDateTime } from "../maintenance/model";
import { riyadhDateKey } from "../reports/model";

/**
 * Tasks the Admin assigns from the branch page (إسناد مهمة). User decisions
 * 2026-12-09: a description (required), an optional task type, the
 * responsible person (required) and an optional backup person, both members
 * of the branch team (Maintenance Supervisor, Worker, or Driver); three
 * statuses new → in_progress → completed, moved forward by the responsible or
 * backup person; shown on their dashboard and as a notification. Schema:
 * migration 20261209180000.
 *
 * Vehicles (user decisions 2026-12-10, migration 20261210170000): the Admin
 * may add an optional vehicle of the branch when the responsible person is a
 * Driver; a Maintenance Supervisor assigns a Driver of their own branch only
 * from an open maintenance card in scope (the task carries that card's
 * vehicle and the card). The Driver starts the trip from the task.
 */

export const ASSIGNMENT_STATUSES = ["new", "in_progress", "completed"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/** Roles that can receive an assigned task. */
export const ASSIGNABLE_ROLES = ["supervisor", "worker", "driver"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/**
 * Roles that must accept a task the Admin assigns to them (user decision 2026-12-20) within
 * ACCEPT_MINUTES; otherwise the database hands it to the backup person, then to others who are
 * Available and Working (migration 20261220150000, which holds the actual limit). Off shift, the
 * minutes start when their next shift begins.
 */
export function mustAccept(role: AssignableRole | null | undefined): boolean {
  return role === "worker" || role === "driver";
}
export const ACCEPT_MINUTES = 10;

export const DESCRIPTION_MIN = 2;
export const DESCRIPTION_MAX = 1000;

export type AssignmentError = "invalidDescription" | "invalidDueDate" | "invalidDuration" | "invalidTaskType" | "invalidAssignee" | "invalidBackup" | "invalidVehicle" | "cardClosed" | "noBranch" | "notTeamMember" | "notFound" | "notAllowed" | "alreadyMoved" | "offerExpired" | "shiftNotStarted" | "activeTask" | "acceptFirst" | "forbidden" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AssignmentInput = Readonly<{ branchId: string; assigneeId: string; backupId: string | null; taskType: TaskType | null; description: string; vehicleId: string | null; dueAt: string | null; /** A maintenance task of more than one day: it does not limit the person to the task card. */ multiDay: boolean; /** Minutes the Admin gives the task (Workers): a busy Worker may accept it, and their own task pauses that long. */ durationMinutes: number | null }>;

export const TASK_MINUTES_MIN = 5;
export const TASK_MINUTES_MAX = 1440;

/** A due date (user decision 2026-12-12) is optional, at least this far ahead, and at most a year ahead. */
export const DUE_MIN_LEAD_MS = 5 * 60_000;
export const DUE_MAX_AHEAD_MS = 366 * 86_400_000;

/** An optional due date: a `datetime-local` value in Saudi time, in the allowed range; undefined when invalid. */
export function parseDueAt(value: unknown, now: number): string | null | undefined {
  if (value !== undefined && value !== null && typeof value !== "string") return undefined;
  const iso = parseLocalDateTime(value ?? "");
  if (iso === null || iso === undefined) return iso;
  const at = Date.parse(iso);
  return at < now + DUE_MIN_LEAD_MS || at > now + DUE_MAX_AHEAD_MS ? undefined : iso;
}

/** Validates the assign form; whether both people are on the branch team is checked by the server. */
export function parseAssignmentInput(raw: Readonly<Record<string, unknown>>, now: number = Date.now()): { ok: true; value: AssignmentInput } | { ok: false; error: AssignmentError } {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const branchId = text(raw.branchId).toLowerCase();
  if (!UUID.test(branchId)) return { ok: false, error: "notTeamMember" };
  const assigneeId = text(raw.assigneeId).toLowerCase();
  if (!UUID.test(assigneeId)) return { ok: false, error: "invalidAssignee" };
  const backupRaw = text(raw.backupId).toLowerCase();
  if (backupRaw && (!UUID.test(backupRaw) || backupRaw === assigneeId)) return { ok: false, error: "invalidBackup" };
  const typeRaw = text(raw.taskType);
  if (typeRaw && !isTaskTypeKey(typeRaw)) return { ok: false, error: "invalidTaskType" };
  const vehicleRaw = text(raw.vehicleId).toLowerCase();
  if (vehicleRaw && !UUID.test(vehicleRaw)) return { ok: false, error: "invalidVehicle" };
  const description = parseDescription(raw.description);
  if (description === null) return { ok: false, error: "invalidDescription" };
  const dueAt = parseDueAt(raw.dueAt, now);
  if (dueAt === undefined) return { ok: false, error: "invalidDueDate" };
  const minutes = text(typeof raw.durationMinutes === "number" ? String(raw.durationMinutes) : raw.durationMinutes);
  const durationMinutes = minutes ? Number(minutes) : null;
  if (durationMinutes !== null && (!Number.isInteger(durationMinutes) || durationMinutes < TASK_MINUTES_MIN || durationMinutes > TASK_MINUTES_MAX)) return { ok: false, error: "invalidDuration" };
  return { ok: true, value: { branchId, assigneeId, backupId: backupRaw || null, taskType: typeRaw || null, description, vehicleId: vehicleRaw || null, dueAt, multiDay: raw.multiDay === true, durationMinutes } };
}

/** A task description: trimmed, inner spaces collapsed, 2–1000 characters; null when invalid. */
export function parseDescription(value: unknown): string | null {
  const description = (typeof value === "string" ? value.trim() : "").replace(/[ \t]+/g, " ");
  return description.length < DESCRIPTION_MIN || description.length > DESCRIPTION_MAX ? null : description;
}

export type TransportInput = Readonly<{ cardId: string; driverId: string; description: string }>;

/** Validates the Supervisor's "assign a driver" form; the card scope and the driver's branch are checked by the server. */
export function parseTransportInput(raw: Readonly<Record<string, unknown>>): { ok: true; value: TransportInput } | { ok: false; error: AssignmentError } {
  const text = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
  const cardId = text(raw.cardId);
  if (!UUID.test(cardId)) return { ok: false, error: "notFound" };
  const driverId = text(raw.driverId);
  if (!UUID.test(driverId)) return { ok: false, error: "invalidAssignee" };
  const description = parseDescription(raw.description);
  if (description === null) return { ok: false, error: "invalidDescription" };
  return { ok: true, value: { cardId, driverId, description } };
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
  /** Set by the Admin when assigning (optional); a task not completed by then is late. */
  dueAt: string | null;
  /** The vehicle the task is about (Driver tasks), with its plate; null when none. */
  vehicleId: string | null;
  plate: string | null;
  /** The maintenance card behind a Supervisor's transport task. */
  cardNumber: number | null;
  /** Deadline for the responsible person to accept; null when the task needs no acceptance. */
  acceptBy: string | null;
  acceptedAt: string | null;
  /** Assigned while the responsible person was off shift: their 10 minutes start with their next shift, at `startsAt` (null: no shift assigned). */
  awaitsShift: boolean;
  startsAt: string | null;
  /** A maintenance task of more than one day, as the Admin marked it. */
  multiDay: boolean;
  /** Minutes the Admin gave the task; accepting it pauses the Worker's own task that long. null: none. */
  durationMinutes: number | null;
  /** People who did not accept in time, oldest first (read for the Admin's list only). */
  missed?: readonly Readonly<{ name: string; starLost: boolean }>[];
}>;

/** Whether the task still waits for its responsible person to accept it. */
export function awaitsAcceptance(task: Pick<AssignedTask, "status" | "acceptBy" | "acceptedAt">): boolean {
  return task.status === "new" && task.acceptBy !== null && task.acceptedAt === null;
}

/** Whether this person must accept the task before anything else. The backup person accepts by starting it. */
export function canAccept(task: Pick<AssignedTask, "status" | "acceptBy" | "acceptedAt" | "assigneeId">, userId: string): boolean {
  return awaitsAcceptance(task) && task.assigneeId === userId;
}

/** Whether this person must wait for their shift before anything else. The backup person may still step in. */
export function waitsForShift(task: Pick<AssignedTask, "awaitsShift" | "assigneeId">, userId: string): boolean {
  return task.awaitsShift && task.assigneeId === userId;
}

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

/**
 * Worker dashboard "Tasks due today" (2026-12-13, now that tasks carry a due
 * date): open tasks due on today's Saudi calendar day, and open tasks already
 * past their due date (including earlier days).
 */
export function dueCounts(tasks: readonly Pick<AssignedTask, "status" | "dueAt">[], now: number): Readonly<{ dueToday: number; overdue: number }> {
  const today = riyadhDateKey(now);
  let dueToday = 0;
  let overdue = 0;
  for (const task of tasks) {
    if (task.status === "completed" || task.dueAt === null) continue;
    const due = Date.parse(task.dueAt);
    if (riyadhDateKey(due) === today) dueToday += 1;
    if (due <= now) overdue += 1;
  }
  return { dueToday, overdue };
}

export function countByStatus(tasks: readonly AssignedTask[]): Record<AssignmentStatus, number> {
  const counts = { new: 0, in_progress: 0, completed: 0 };
  for (const task of tasks) counts[task.status] += 1;
  return counts;
}
