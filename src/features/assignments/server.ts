import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { serverBranchId } from "@/features/auth/session";
import { displayNames } from "@/features/tracking/server";
import type { TaskType, TaskTypeNames } from "@/features/work/model";
import { ASSIGNABLE_ROLES, nextStatus, sortAssignments, type AssignableRole, type AssignedTask, type AssignmentError, type AssignmentInput, type AssignmentStatus } from "./model";

/**
 * Assigned tasks (server-only table `assigned_tasks`, migration
 * 20261209180000). Callers authorize first: `tasks:assign` (Admin: assign and
 * list a branch's tasks) or `tasks:assigned` (own tasks only: list and move
 * forward). Every query here is scoped to the given branch or person.
 */

export class AssignmentStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`assignments ${operation} failed (${code ?? "unknown"})`);
    this.name = "AssignmentStoreError";
    this.code = code;
  }
}

export function reportAssignmentError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `assignments:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Client = ReturnType<typeof createSupabaseAdminClient>;
type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

export type BranchTeamMember = Readonly<{
  id: string;
  name: string;
  /** null when the account's role cannot receive tasks (for example a vehicle supervisor without a business role). */
  role: AssignableRole | null;
  branchSupervisor: boolean;
  vehicles: number;
}>;

function nameOf(user: AuthUser): string {
  const fullName = typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name.trim() : "";
  const username = typeof user.app_metadata?.username === "string" ? user.app_metadata.username : "";
  return fullName || username || "—";
}

function assignableRole(user: AuthUser): AssignableRole | null {
  const role = resolveRoleFromAppMetadata(user.app_metadata);
  return (ASSIGNABLE_ROLES as readonly string[]).includes(role ?? "") ? (role as AssignableRole) : null;
}

/**
 * The branch team: the branch supervisor and the supervisors of its vehicles,
 * plus every Maintenance Supervisor, Worker, and Driver whose server-held
 * branch (`app_metadata.branch_id`) is this branch.
 */
export async function loadBranchTeam(client: Client, branchId: string, supervisorIds: { branch: string | null; vehicles: readonly (string | null)[] }): Promise<BranchTeamMember[]> {
  const { data, error } = await client.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new AssignmentStoreError("users", error.code);
  const users = data.users as AuthUser[];
  const vehicleCount = new Map<string, number>();
  for (const id of supervisorIds.vehicles) if (id) vehicleCount.set(id, (vehicleCount.get(id) ?? 0) + 1);
  const ids = new Set<string>([...vehicleCount.keys(), ...(supervisorIds.branch ? [supervisorIds.branch] : [])]);
  for (const user of users) if (assignableRole(user) && serverBranchId(user.app_metadata) === branchId) ids.add(user.id);
  const byId = new Map(users.map((user) => [user.id, user]));
  const order: Record<string, number> = { supervisor: 0, worker: 1, driver: 2 };
  return [...ids].map((id) => {
    const user = byId.get(id);
    return {
      id,
      name: user ? nameOf(user) : "—",
      role: user ? assignableRole(user) : null,
      branchSupervisor: id === supervisorIds.branch,
      vehicles: vehicleCount.get(id) ?? 0,
    };
  }).sort((a, b) => Number(b.branchSupervisor) - Number(a.branchSupervisor) || (order[a.role ?? ""] ?? 3) - (order[b.role ?? ""] ?? 3) || b.vehicles - a.vehicles || a.name.localeCompare(b.name, "ar"));
}

/** Supervisor ids of a branch: the branch supervisor and each vehicle's supervisor. */
async function branchSupervisorIds(client: Client, branchId: string): Promise<{ exists: boolean; branch: string | null; vehicles: (string | null)[] }> {
  const [branch, vehicles] = await Promise.all([
    client.from("branches").select("supervisor_id").eq("id", branchId).maybeSingle(),
    client.from("vehicles").select("supervisor_id").eq("branch_id", branchId).limit(2000),
  ]);
  if (branch.error) throw new AssignmentStoreError("branch", branch.error.code);
  if (vehicles.error) throw new AssignmentStoreError("vehicles", vehicles.error.code);
  return {
    exists: branch.data !== null,
    branch: (branch.data as { supervisor_id: string | null } | null)?.supervisor_id ?? null,
    vehicles: ((vehicles.data ?? []) as { supervisor_id: string | null }[]).map((row) => row.supervisor_id),
  };
}

type TaskRow = {
  id: string; branch_id: string; task_type: TaskType | null; task_type_names: TaskTypeNames | null; description: string;
  assignee_id: string; backup_id: string | null; status: AssignmentStatus; created_by: string; created_at: string;
  started_at: string | null; started_by: string | null; completed_at: string | null; completed_by: string | null;
  branch: { name: string } | null;
};
const TASK_COLUMNS = "id,branch_id,task_type,task_type_names,description,assignee_id,backup_id,status,created_by,created_at,started_at,started_by,completed_at,completed_by,branch:branches(name)";

async function toTasks(client: Client, rows: readonly TaskRow[]): Promise<AssignedTask[]> {
  const people = new Set<string>();
  for (const row of rows) for (const id of [row.assignee_id, row.backup_id, row.created_by, row.started_by, row.completed_by]) if (id) people.add(id);
  const names = await displayNames(client, [...people]);
  const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : null);
  return sortAssignments(rows.map((row) => ({
    id: row.id,
    branchId: row.branch_id,
    branch: row.branch?.name ?? null,
    taskType: row.task_type,
    taskTypeNames: row.task_type_names,
    description: row.description,
    assigneeId: row.assignee_id,
    assignee: name(row.assignee_id) ?? "—",
    backupId: row.backup_id,
    backup: name(row.backup_id),
    status: row.status,
    createdBy: name(row.created_by) ?? "—",
    createdAt: row.created_at,
    startedAt: row.started_at,
    startedBy: name(row.started_by),
    completedAt: row.completed_at,
    completedBy: name(row.completed_by),
  })));
}

const LIST_LIMIT = 200;

/** A branch's assigned tasks (Admin). */
export async function listBranchAssignments(branchId: string): Promise<AssignedTask[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("assigned_tasks").select(TASK_COLUMNS).eq("branch_id", branchId).order("created_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new AssignmentStoreError("branchList", error.code);
  return toTasks(client, (data ?? []) as unknown as TaskRow[]);
}

/** Tasks where the person is responsible or backup: every open one, and those completed in the last 30 days. */
export async function listMyAssignments(userId: string, now: number = Date.now()): Promise<AssignedTask[]> {
  const client = createSupabaseAdminClient();
  const since = new Date(now - 30 * 86_400_000).toISOString();
  const { data, error } = await client.from("assigned_tasks").select(TASK_COLUMNS)
    .or(`assignee_id.eq.${userId},backup_id.eq.${userId}`)
    .order("created_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new AssignmentStoreError("myList", error.code);
  const rows = ((data ?? []) as unknown as TaskRow[]).filter((row) => row.status !== "completed" || (row.completed_at ?? "") >= since);
  return toTasks(client, rows);
}

/**
 * Assigns a task: both people must be on the branch team with a role that can
 * receive tasks; the type must exist and not be hidden. Then notifies the
 * responsible and backup person (a failed notification never undoes the task).
 */
export async function createAssignment(adminId: string, input: AssignmentInput): Promise<{ ok: true; id: string } | { ok: false; error: AssignmentError }> {
  const client = createSupabaseAdminClient();
  const supervisors = await branchSupervisorIds(client, input.branchId);
  if (!supervisors.exists) return { ok: false, error: "notTeamMember" };
  const team = await loadBranchTeam(client, input.branchId, supervisors);
  const eligible = new Set(team.filter((member) => member.role !== null).map((member) => member.id));
  if (!eligible.has(input.assigneeId)) return { ok: false, error: "notTeamMember" };
  if (input.backupId && !eligible.has(input.backupId)) return { ok: false, error: "invalidBackup" };
  if (input.taskType) {
    const type = await client.from("worker_task_types").select("hidden").eq("key", input.taskType).maybeSingle();
    if (type.error) throw new AssignmentStoreError("type", type.error.code);
    if (!type.data || (type.data as { hidden: boolean }).hidden) return { ok: false, error: "invalidTaskType" };
  }

  const { data, error } = await client.from("assigned_tasks").insert({
    branch_id: input.branchId,
    task_type: input.taskType,
    description: input.description,
    assignee_id: input.assigneeId,
    backup_id: input.backupId,
    created_by: adminId,
  }).select("id").single();
  if (error || !data) {
    if (error?.code === "23514" || error?.code === "23503") return { ok: false, error: "failed" };
    throw new AssignmentStoreError("create", error?.code);
  }
  const id = (data as { id: string }).id;

  const recipients = [input.assigneeId, ...(input.backupId ? [input.backupId] : [])];
  const notify = await client.from("notifications").insert(recipients.map((recipient) => ({
    recipient_id: recipient,
    category: "tasks",
    priority: "normal",
    title: input.description.slice(0, 200),
    body: null,
    entity_type: "assigned_task",
    entity_id: id,
  })));
  if (notify.error) reportAssignmentError("notify", new AssignmentStoreError("notify", notify.error.code));
  return { ok: true, id };
}

/**
 * Moves one of the person's tasks forward one step (new → in_progress →
 * completed). `from` is the status the person saw: a task already moved by
 * the other person is reported as `alreadyMoved`, never moved twice.
 */
export async function advanceAssignment(userId: string, taskId: string, from: AssignmentStatus): Promise<{ ok: true; status: AssignmentStatus } | { ok: false; error: AssignmentError }> {
  const to = nextStatus(from);
  if (!to) return { ok: false, error: "alreadyMoved" };
  const client = createSupabaseAdminClient();
  const current = await client.from("assigned_tasks").select("status,assignee_id,backup_id").eq("id", taskId).maybeSingle();
  if (current.error) throw new AssignmentStoreError("task", current.error.code);
  const row = current.data as { status: AssignmentStatus; assignee_id: string; backup_id: string | null } | null;
  if (!row || (row.assignee_id !== userId && row.backup_id !== userId)) return { ok: false, error: "notFound" };
  if (row.status !== from) return { ok: false, error: "alreadyMoved" };

  const now = new Date().toISOString();
  const patch = to === "in_progress" ? { status: to, started_at: now, started_by: userId } : { status: to, completed_at: now, completed_by: userId };
  const { data, error } = await client.from("assigned_tasks").update(patch).eq("id", taskId).eq("status", from)
    .or(`assignee_id.eq.${userId},backup_id.eq.${userId}`).select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "alreadyMoved" };
    throw new AssignmentStoreError("advance", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true, status: to } : { ok: false, error: "alreadyMoved" };
}
