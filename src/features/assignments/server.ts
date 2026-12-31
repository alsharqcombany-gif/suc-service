import "server-only";
import { eventNow, recordId, storedEarlier, syncContext } from "@/features/offline/context";
import { isBannedUntil } from "@/features/view-as/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { serverBranchId } from "@/features/auth/session";
import { displayNames } from "@/features/tracking/server";
import type { TaskType, TaskTypeNames } from "@/features/work/model";
import { typeAvailableInBranch } from "@/features/excellence/model";
import { cardInScope, type Actor } from "@/features/maintenance/server";
import { ASSIGNABLE_ROLES, mustAccept, nextStatus, sortAssignments, type AssignableRole, type AssignedTask, type AssignmentError, type AssignmentInput, type AssignmentStatus, type TransportInput } from "./model";
import { accountLabel } from "@/features/auth/display-name";
import { avatarUrlOf } from "@/features/avatars/model";
import { loadAccounts } from "@/features/auth/account-directory";
import { readAll } from "@/lib/supabase/read-all";
import { inChunks } from "@/lib/supabase/in-chunks";
import type { Availability } from "@/features/availability/model";
import { isActiveTaskRefusal, loadAvailability } from "@/features/availability/server";
import { holdErrorOf, summarizeHolds, NO_HOLDS, type HoldError } from "@/features/work/holds";
import { loadHolds } from "@/features/work/holds-server";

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
type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown>; banned_until?: string | null };

export type BranchTeamMember = Readonly<{
  id: string;
  name: string;
  /** Address of the profile picture; null = none. */
  avatarUrl: string | null;
  /** null when the account's role cannot receive tasks (for example a vehicle supervisor without a business role). */
  role: AssignableRole | null;
  branchSupervisor: boolean;
  vehicles: number;
  /** Available (no task or trip) and working (their shift is under way); null when it could not be read. */
  availability: Availability | null;
  /** Suspended or scheduled for deletion: still on the team page, but cannot be given a task (2026-12-24). */
  closed: boolean;
}>;

function nameOf(user: AuthUser): string {
  return accountLabel(user);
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
  const named = [...supervisorIds.vehicles, supervisorIds.branch].filter((id): id is string => Boolean(id));
  const [members, supervisors] = await Promise.all([loadAccounts(client, { branchId }), loadAccounts(client, { ids: named })])
    .catch((error: { code?: string }) => { throw new AssignmentStoreError("users", error.code); });
  const users: AuthUser[] = [...members, ...supervisors];
  const vehicleCount = new Map<string, number>();
  for (const id of supervisorIds.vehicles) if (id) vehicleCount.set(id, (vehicleCount.get(id) ?? 0) + 1);
  const ids = new Set<string>([...vehicleCount.keys(), ...(supervisorIds.branch ? [supervisorIds.branch] : [])]);
  for (const user of users) if (assignableRole(user) && serverBranchId(user.app_metadata) === branchId) ids.add(user.id);
  const byId = new Map(users.map((user) => [user.id, user]));
  const now = Date.now();
  const order: Record<string, number> = { supervisor: 0, worker: 1, driver: 2 };
  const availability = await loadAvailability([...ids]).catch((error: unknown) => { reportAssignmentError("availability", error); return new Map<string, Availability>(); });
  return [...ids].map((id) => {
    const user = byId.get(id);
    return {
      id,
      name: user ? nameOf(user) : "—",
      avatarUrl: user ? avatarUrlOf(user) : null,
      role: user ? assignableRole(user) : null,
      branchSupervisor: id === supervisorIds.branch,
      vehicles: vehicleCount.get(id) ?? 0,
      availability: availability.get(id) ?? null,
      closed: isBannedUntil(user?.banned_until, now),
    };
  }).sort((a, b) => Number(b.branchSupervisor) - Number(a.branchSupervisor) || (order[a.role ?? ""] ?? 3) - (order[b.role ?? ""] ?? 3) || b.vehicles - a.vehicles || a.name.localeCompare(b.name, "ar"));
}

/** Supervisor ids of a branch: the branch supervisor and each vehicle's supervisor. */
async function branchSupervisorIds(client: Client, branchId: string): Promise<{ exists: boolean; branch: string | null; vehicles: (string | null)[] }> {
  const [branch, vehicles] = await Promise.all([
    client.from("branches").select("supervisor_id").eq("id", branchId).maybeSingle(),
    readAll((from, to) => client.from("vehicles").select("supervisor_id").eq("branch_id", branchId).order("id").range(from, to)),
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
  vehicle_id: string | null;
  due_at: string | null;
  scheduled_at: string | null;
  accept_by: string | null;
  accepted_at: string | null;
  awaits_shift: boolean;
  multi_day_maintenance: boolean;
  duration_minutes: number | null;
  close_reason: string | null;
  location_lat: number | null;
  location_lng: number | null;
  branch: { name: string } | null;
  vehicle: { plate_number: string } | null;
  card: { card_number: number | string } | null;
};
const TASK_COLUMNS = "id,branch_id,task_type,task_type_names,description,assignee_id,backup_id,status,created_by,created_at,started_at,started_by,completed_at,completed_by,vehicle_id,due_at,scheduled_at,accept_by,accepted_at,awaits_shift,multi_day_maintenance,duration_minutes,close_reason,location_lat,location_lng,branch:branches(name),vehicle:vehicles(plate_number),card:maintenance_cards(card_number)";

async function toTasks(client: Client, rows: readonly TaskRow[]): Promise<AssignedTask[]> {
  const people = new Set<string>();
  for (const row of rows) for (const id of [row.assignee_id, row.backup_id, row.created_by, row.started_by, row.completed_by]) if (id) people.add(id);
  const waiting = rows.filter((row) => row.awaits_shift).map((row) => row.assignee_id);
  // Holds (2026-12-22) are read for tasks in progress only: nothing else can be on hold or wait for a decision.
  const active = rows.filter((row) => row.status === "in_progress").map((row) => row.id);
  const now = Date.now();
  const [names, shifts, holds] = await Promise.all([
    displayNames(client, [...people]),
    loadAvailability(waiting).catch((error: unknown) => { reportAssignmentError("nextShift", error); return new Map<string, Availability>(); }),
    active.length > 0 ? loadHolds(client, active, "assigned_task_id") : Promise.resolve(new Map()),
  ]);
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
    startedById: row.started_by,
    completedAt: row.completed_at,
    completedBy: name(row.completed_by),
    ...(row.close_reason === "auto" ? { autoClosed: true } : {}),
    dueAt: row.due_at,
    scheduledAt: row.scheduled_at,
    hold: holds.has(row.id) ? summarizeHolds(holds.get(row.id)!, now) : NO_HOLDS,
    vehicleId: row.vehicle_id,
    plate: row.vehicle?.plate_number ?? null,
    cardNumber: row.card ? Number(row.card.card_number) : null,
    acceptBy: row.accept_by,
    acceptedAt: row.accepted_at,
    awaitsShift: row.awaits_shift,
    startsAt: row.awaits_shift ? shifts.get(row.assignee_id)?.nextShiftAt ?? null : null,
    multiDay: row.multi_day_maintenance,
    durationMinutes: row.duration_minutes,
    location: row.location_lat !== null && row.location_lng !== null ? { lat: row.location_lat, lng: row.location_lng } : null,
  })));
}

/** Adds, per task, the people who did not accept it in time, and whether it went to someone else. */
async function withMissedOffers(client: Client, tasks: readonly AssignedTask[]): Promise<AssignedTask[]> {
  const asked = tasks.filter((task) => task.acceptBy !== null).map((task) => task.id);
  if (asked.length === 0) return [...tasks];
  const { data, error } = await inChunks(asked, (chunk) => client.from("assigned_task_offers").select("task_id,user_id,position,penalty_stars").eq("status", "expired").in("task_id", chunk).order("position").limit(1000));
  if (error) throw new AssignmentStoreError("offers", error.code);
  const rows = (data ?? []) as { task_id: string; user_id: string; position: number; penalty_stars: number }[];
  const names = await displayNames(client, [...new Set(rows.map((row) => row.user_id))]);
  const missed = new Map<string, { name: string; starLost: boolean }[]>();
  for (const row of rows) missed.set(row.task_id, [...(missed.get(row.task_id) ?? []), { name: names.get(row.user_id)?.name ?? "—", starLost: row.penalty_stars > 0 }]);
  // The first person's offer lapsed and the task now has someone else: it was handed on.
  const firstPerson = new Map(rows.filter((row) => row.position === 1).map((row) => [row.task_id, row.user_id]));
  return tasks.map((task) => ({ ...task, missed: missed.get(task.id) ?? [], reassigned: (firstPerson.get(task.id) ?? task.assigneeId) !== task.assigneeId }));
}

const LIST_LIMIT = 200;

/** A branch's assigned tasks (Admin). */
export async function listBranchAssignments(branchId: string): Promise<AssignedTask[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("assigned_tasks").select(TASK_COLUMNS).eq("branch_id", branchId).order("created_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new AssignmentStoreError("branchList", error.code);
  return withMissedOffers(client, await toTasks(client, (data ?? []) as unknown as TaskRow[]));
}

/** Tasks where the person is responsible or backup: every open one, and those completed in the last 30 days. */
export async function listMyAssignments(userId: string, now: number = Date.now()): Promise<AssignedTask[]> {
  const client = createSupabaseAdminClient();
  const since = new Date(now - 30 * 86_400_000).toISOString();
  const { data, error } = await client.from("assigned_tasks").select(TASK_COLUMNS)
    .or(`assignee_id.eq.${userId},backup_id.eq.${userId}`)
    // In the database, so an old open task never drops out behind newer finished ones (2026-12-24).
    .or(`status.neq.completed,completed_at.gte."${since}"`)
    .order("created_at", { ascending: false }).limit(LIST_LIMIT);
  if (error) throw new AssignmentStoreError("myList", error.code);
  return toTasks(client, (data ?? []) as unknown as TaskRow[]);
}

/**
 * Assigns a task: both people must be on the branch team with a role that can
 * receive tasks; the type must exist and not be hidden. A Worker or Driver must
 * accept within 10 minutes (2026-12-20): the database sets the deadline, records
 * the offer and hands the task on when it lapses; off shift, all of that starts with
 * their next shift. Then notifies the backup person, and a responsible person who is
 * a Supervisor or off shift; a person asked to accept is notified by the offer
 * itself (`features/notifications`). A failed notification never undoes the task.
 */
export async function createAssignment(adminId: string, input: AssignmentInput): Promise<{ ok: true; id: string } | { ok: false; error: AssignmentError }> {
  const client = createSupabaseAdminClient();
  const supervisors = await branchSupervisorIds(client, input.branchId);
  if (!supervisors.exists) return { ok: false, error: "notTeamMember" };
  const team = await loadBranchTeam(client, input.branchId, supervisors);
  const eligible = new Set(team.filter((member) => member.role !== null && !member.closed).map((member) => member.id));
  if (!eligible.has(input.assigneeId)) return { ok: false, error: "notTeamMember" };
  const needsAcceptance = mustAccept(team.find((member) => member.id === input.assigneeId)?.role);
  if (input.backupId && !eligible.has(input.backupId)) return { ok: false, error: "invalidBackup" };
  if (input.vehicleId) {
    // A vehicle (2026-12-10) is for tasks whose responsible person is a Driver, and must belong to the branch.
    if (team.find((member) => member.id === input.assigneeId)?.role !== "driver") return { ok: false, error: "invalidVehicle" };
    const vehicle = await client.from("vehicles").select("id").eq("id", input.vehicleId).eq("branch_id", input.branchId).maybeSingle();
    if (vehicle.error) throw new AssignmentStoreError("vehicle", vehicle.error.code);
    if (!vehicle.data) return { ok: false, error: "invalidVehicle" };
  }
  if (input.taskType) {
    const type = await client.from("worker_task_types").select("hidden,branch_id").eq("key", input.taskType).maybeSingle();
    if (type.error) throw new AssignmentStoreError("type", type.error.code);
    const typeRow = type.data as { hidden: boolean; branch_id: string | null } | null;
    // A type limited to one branch (2026-12-12) can only be assigned there.
    if (!typeRow || typeRow.hidden || !typeAvailableInBranch(typeRow.branch_id, input.branchId)) return { ok: false, error: "invalidTaskType" };
  }

  const { data, error } = await client.from("assigned_tasks").insert({
    ...recordId(),
    branch_id: input.branchId,
    task_type: input.taskType,
    description: input.description,
    assignee_id: input.assigneeId,
    backup_id: input.backupId,
    vehicle_id: input.vehicleId,
    due_at: input.dueAt,
    scheduled_at: input.scheduledAt,
    location_lat: input.location?.lat ?? null,
    location_lng: input.location?.lng ?? null,
    // Any value asks for acceptance; the database sets the deadline from its own clock.
    accept_by: needsAcceptance ? new Date().toISOString() : null,
    multi_day_maintenance: needsAcceptance && input.multiDay,
    duration_minutes: team.find((member) => member.id === input.assigneeId)?.role === "worker" ? input.durationMinutes : null,
    created_by: adminId,
  }).select("id,awaits_shift").single();
  if (error || !data) {
    const earlier = storedEarlier(error?.code);
    if (earlier) return { ok: true, id: earlier };
    if (error?.code === "23514" || error?.code === "23503") return { ok: false, error: "failed" };
    throw new AssignmentStoreError("create", error?.code);
  }
  const { id, awaits_shift: awaitsShift } = data as { id: string; awaits_shift: boolean };
  await notifyAssignees(client, id, input.description, [...(needsAcceptance && !awaitsShift ? [] : [input.assigneeId]), ...(input.backupId ? [input.backupId] : [])]);
  return { ok: true, id };
}

/** Tells the responsible and backup person about a new task; a failed notification never undoes the task. */
async function notifyAssignees(client: Client, id: string, description: string, recipients: readonly string[]) {
  if (recipients.length === 0) return;
  const notify = await client.from("notifications").insert(recipients.map((recipient) => ({
    recipient_id: recipient,
    category: "tasks",
    priority: "normal",
    title: description.slice(0, 200),
    body: null,
    entity_type: "assigned_task",
    entity_id: id,
  })));
  if (notify.error) reportAssignmentError("notify", new AssignmentStoreError("notify", notify.error.code));
}

export type TransportDriver = Readonly<{ id: string; name: string }>;

/** Driver accounts whose server-held branch is `branchId` (the Supervisor's own branch). */
export async function listBranchDrivers(branchId: string | null): Promise<TransportDriver[]> {
  if (!branchId) return [];
  const client = createSupabaseAdminClient();
  const users = await loadAccounts(client, { branchId, roles: ["driver"] }).catch((error: { code?: string }) => { throw new AssignmentStoreError("users", error.code); });
  const now = Date.now();
  return (users as AuthUser[])
    .filter((user) => assignableRole(user) === "driver" && !isBannedUntil(user.banned_until, now) && serverBranchId(user.app_metadata) === branchId)
    .map((user) => ({ id: user.id, name: nameOf(user) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

/**
 * A Maintenance Supervisor assigns a Driver to move a card's vehicle (user
 * decision 2026-12-10: only from an open maintenance card, for example to the
 * workshop or back). The card must be open and in the supervisor's scope; the
 * Driver must belong to the supervisor's own server-held branch. The task's
 * branch is that branch, so the Admin sees it on the branch page too.
 */
export async function createTransportAssignment(actor: Actor, actorBranchId: string | null, input: TransportInput): Promise<{ ok: true; id: string } | { ok: false; error: AssignmentError }> {
  if (!actorBranchId) return { ok: false, error: "noBranch" };
  const client = createSupabaseAdminClient();
  if (!(await cardInScope(client, actor, input.cardId))) return { ok: false, error: "notFound" };
  const card = await client.from("maintenance_cards").select("vehicle_id,status").eq("id", input.cardId).maybeSingle();
  if (card.error) throw new AssignmentStoreError("card", card.error.code);
  const row = card.data as { vehicle_id: string; status: string } | null;
  if (!row) return { ok: false, error: "notFound" };
  if (row.status !== "open") return { ok: false, error: "cardClosed" };
  const drivers = await listBranchDrivers(actorBranchId);
  if (!drivers.some((driver) => driver.id === input.driverId)) return { ok: false, error: "notTeamMember" };

  const { data, error } = await client.from("assigned_tasks").insert({
    ...recordId(),
    branch_id: actorBranchId,
    task_type: null,
    description: input.description,
    assignee_id: input.driverId,
    backup_id: null,
    vehicle_id: row.vehicle_id,
    maintenance_card_id: input.cardId,
    created_by: actor.id,
  }).select("id").single();
  if (error || !data) {
    const earlier = storedEarlier(error?.code);
    if (earlier) return { ok: true, id: earlier };
    if (error?.code === "23514" || error?.code === "23503") return { ok: false, error: "failed" };
    throw new AssignmentStoreError("transport", error?.code);
  }
  const id = (data as { id: string }).id;
  await notifyAssignees(client, id, input.description, [input.driverId]);
  return { ok: true, id };
}

/**
 * The responsible person accepts a task offered to them. The database decides (one
 * transaction, its own clock): `offerExpired` when the time ran out and the task went
 * to someone else. Accepting a task that needs no acceptance, or twice, succeeds.
 */
export async function acceptAssignment(userId: string, taskId: string): Promise<{ ok: true } | { ok: false; error: AssignmentError }> {
  const { data, error } = await createSupabaseAdminClient().rpc("assigned_task_accept", { p_task: taskId, p_actor: userId });
  if (error) throw new AssignmentStoreError("accept", error.code);
  if (data === "accepted") return { ok: true };
  return { ok: false, error: data === "scheduled" ? "notYet" : data === "waiting" ? "shiftNotStarted" : data === "busy" ? "activeTask" : data === "expired" ? "offerExpired" : data === "moved" ? "alreadyMoved" : "notFound" };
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
  const current = await client.from("assigned_tasks").select("status,assignee_id,backup_id,accept_by,accepted_at,awaits_shift,scheduled_at,created_at,started_at,started_by,completed_by").eq("id", taskId).maybeSingle();
  if (current.error) throw new AssignmentStoreError("task", current.error.code);
  const row = current.data as { status: AssignmentStatus; assignee_id: string; backup_id: string | null; accept_by: string | null; accepted_at: string | null; awaits_shift: boolean; scheduled_at: string | null; created_at: string; started_at: string | null; started_by: string | null; completed_by: string | null } | null;
  if (!row || (row.assignee_id !== userId && row.backup_id !== userId)) return { ok: false, error: "notFound" };
  if (syncContext()?.replay && row.status === to && (to === "in_progress" ? row.started_by : row.completed_by) === userId) return { ok: true, status: to };
  // Completed without a connection, and closed by the system before that arrived (2026-12-29): it ended when the person ended it.
  if (row.status === "completed" && to === "completed" && syncContext()?.late) {
    const late = await client.rpc("assigned_task_finish_late", { p_task: taskId, p_actor: userId, p_at: new Date(eventNow()).toISOString() });
    if (late.error) throw new AssignmentStoreError("finishLate", late.error.code);
    if (late.data === true) return { ok: true, status: to };
  }
  if (row.status !== from) return { ok: false, error: "alreadyMoved" };
  // Nobody starts a task before its start time (2026-12-22; also enforced by the database).
  if (from === "new" && row.scheduled_at && Date.parse(row.scheduled_at) > eventNow()) return { ok: false, error: "notYet" };
  // The responsible person accepts first (also enforced by the database); the backup person accepts by starting.
  if (from === "new" && row.awaits_shift && row.assignee_id === userId) return { ok: false, error: "shiftNotStarted" };
  if (from === "new" && row.accept_by && !row.accepted_at && row.assignee_id === userId) return { ok: false, error: "acceptFirst" };

  // Never before what came first, however wrong the device's clock was.
  const now = new Date(Math.max(eventNow(), Date.parse(row.started_at ?? row.accepted_at ?? row.created_at))).toISOString();
  const patch = to === "in_progress" ? { status: to, started_at: now, started_by: userId } : { status: to, completed_at: now, completed_by: userId };
  const { data, error } = await client.from("assigned_tasks").update(patch).eq("id", taskId).eq("status", from)
    .or(`assignee_id.eq.${userId},backup_id.eq.${userId}`).select("id");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "alreadyMoved" };
    if (isActiveTaskRefusal(error)) return { ok: false, error: "activeTask" };
    if (error.message?.includes("suc:not_yet")) return { ok: false, error: "notYet" };
    if (error.message?.includes("suc:on_hold")) return { ok: false, error: "onHold" };
    throw new AssignmentStoreError("advance", error.code);
  }
  return (data ?? []).length === 1 ? { ok: true, status: to } : { ok: false, error: "alreadyMoved" };
}

/**
 * Holds on assigned tasks (2026-12-22): the database checks that the caller started the task, that it
 * is theirs and in progress, and applies the Workers' rules (first 15 minutes at once, the rest by
 * request). Returns "granted" or "requested".
 */
export async function holdAssignment(userId: string, taskId: string, reason: string, openEnded: boolean): Promise<{ ok: true; outcome: "granted" | "requested" } | { ok: false; error: HoldError }> {
  const { data, error } = await createSupabaseAdminClient().rpc("assigned_task_hold_add", { p_task: taskId, p_actor: userId, p_reason: reason, p_open_ended: openEnded });
  if (error) {
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new AssignmentStoreError("hold", error.code);
  }
  return { ok: true, outcome: data === "requested" ? "requested" : "granted" };
}

/** Ends the caller's running hold on their task; nothing to do when it already ended. */
export async function resumeAssignment(userId: string, taskId: string): Promise<{ ok: true } | { ok: false; error: HoldError }> {
  const { error } = await createSupabaseAdminClient().rpc("assigned_task_hold_resume", { p_task: taskId, p_actor: userId });
  if (error) {
    const known = holdErrorOf(error.message);
    if (known) return { ok: false, error: known };
    throw new AssignmentStoreError("resume", error.code);
  }
  return { ok: true };
}
