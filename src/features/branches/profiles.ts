import "server-only";
import { authorize, serverBranchId } from "@/features/auth/session";
import { hasPermission, travelerRolesFor, resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { readAccountProfile } from "@/features/auth/profile";
import { loadBranchTeam, type BranchTeamMember } from "@/features/assignments/server";
import type { ShiftNames, WorkShift } from "@/features/availability/model";
import { listWorkShifts, loadPersonShift, reportAvailabilityError } from "@/features/availability/server";
import { loadVehicleDetail, type VehicleDetail } from "@/features/monitor/server";
import { isInternalEmail } from "@/features/registration/model";
import type { TaskType, TaskTypeNames, WorkReport, WorkStatus } from "@/features/work/model";
import { loadPersonReport } from "@/features/work/server";
import { formatPhone } from "@/lib/phone";
import type { SystemRoleKey } from "@/lib/roles";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { readAll } from "@/lib/supabase/read-all";

/**
 * Profile pages opened from the Admin branch page: one team member, or one
 * vehicle of the branch. Both authorize `branches:manage` and only open
 * records that belong to the branch in the URL, so they show nothing the
 * branch page itself does not already reach.
 */

type Client = ReturnType<typeof createSupabaseAdminClient>;
type AuthUser = { id: string; email?: string | null; phone?: string | null; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_LIMIT = 50;
/** Safety bound on the rated tasks read to average a team's ratings (fallback only). */
const MAX_RATED_TASKS = 20_000;
/** PostgREST / Postgres codes for a function that does not exist (yet). */
const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

/** Average of the ratings a Worker received on approved tasks (1–5). */
export type PersonRating = Readonly<{ average: number; count: number }>;

/** Ratings of these people, keyed by id; people without a rated task are absent. */
export async function loadRatings(client: Client, ids: readonly string[]): Promise<Map<string, PersonRating>> {
  const result = new Map<string, PersonRating>();
  if (ids.length === 0) return result;
  // Sum and count per person from the database (2026-12-17, migration 20261217100000): one row per
  // person instead of every rated task. The average is divided here, as before.
  const totals = await client.rpc("worker_rating_totals", { p_worker_ids: [...ids] });
  if (!totals.error) {
    for (const row of (totals.data ?? []) as { worker_id: string; rating_sum: number | string; rated: number }[]) {
      result.set(row.worker_id, { average: Number(row.rating_sum) / row.rated, count: row.rated });
    }
    return result;
  }
  if (!MISSING_FUNCTION.has(totals.error.code ?? "")) throw new Error(`ratings failed (${totals.error.code})`);
  // Until the function is applied: every rated task, averaged here.
  const { data, error } = await client.from("worker_work_reports").select("worker_id,rating")
    .in("worker_id", [...ids]).not("rating", "is", null).limit(MAX_RATED_TASKS);
  if (error) throw new Error(`ratings failed (${error.code})`);
  const sums = new Map<string, { total: number; count: number }>();
  for (const row of (data ?? []) as { worker_id: string; rating: number }[]) {
    const entry = sums.get(row.worker_id) ?? { total: 0, count: 0 };
    entry.total += row.rating;
    entry.count += 1;
    sums.set(row.worker_id, entry);
  }
  for (const [id, { total, count }] of sums) result.set(id, { average: total / count, count });
  return result;
}

async function branchContext(client: Client, branchId: string) {
  const [branch, vehicles] = await Promise.all([
    client.from("branches").select("name,supervisor_id").eq("id", branchId).maybeSingle(),
    readAll((from, to) => client.from("vehicles").select("supervisor_id").eq("branch_id", branchId).order("id").range(from, to)),
  ]);
  if (branch.error || vehicles.error) throw new Error(`branch context failed (${branch.error?.code ?? vehicles.error?.code})`);
  const row = branch.data as { name: string; supervisor_id: string | null } | null;
  if (!row) return null;
  return {
    name: row.name,
    supervisors: { branch: row.supervisor_id, vehicles: ((vehicles.data ?? []) as { supervisor_id: string | null }[]).map((item) => item.supervisor_id) },
  };
}

export type PersonVehicle = Readonly<{ id: string; plate: string; description: string | null; status: string; branchId: string | null; branchName: string | null }>;
export type PersonTrip = Readonly<{ id: string; number: number | null; plate: string | null; destination: string | null; startedAt: string | null; endedAt: string | null }>;
export type PersonTask = Readonly<{ id: string; title: string | null; taskType: TaskType | null; taskTypeNames: TaskTypeNames | null; plate: string | null; status: WorkStatus; rating: number | null; completedAt: string | null; createdAt: string }>;

export type BranchPerson = Readonly<{
  branchId: string;
  branchName: string;
  member: BranchTeamMember;
  /** The account's system role (may differ from the assignable role, e.g. a vehicle supervisor without one). */
  systemRole: SystemRoleKey | null;
  /** The account's own branch (server-held); may differ from this branch for a supervisor here by assignment. */
  homeBranchId: string | null;
  age: number | null;
  phone: string | null;
  email: string | null;
  /** The shift they are on (picked, or assigned by the Admin); null when none. `shift` is the text saved in their profile. */
  shiftId: string | null;
  shiftNames: ShiftNames | null;
  shift: string | null;
  /** The shifts the Admin can put this person on; null when they could not be loaded. */
  shifts: WorkShift[] | null;
  /** Only Workers receive ratings. */
  rating: PersonRating | null;
  vehicles: PersonVehicle[];
  trips: PersonTrip[];
  /** null when the person is not a Worker and has no recorded tasks. */
  tasks: PersonTask[] | null;
}>;

export type ProfileResult<T> = { ok: true; value: T | null } | { ok: false; reason: "forbidden" | "unavailable" };

function logError(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `branches:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

/** True when this person is on this branch's team (the people its page lists). Callers authorize first. */
export async function isBranchTeamMember(branchId: string, userId: string): Promise<boolean> {
  if (!UUID.test(branchId) || !UUID.test(userId)) return false;
  const client = createSupabaseAdminClient();
  const context = await branchContext(client, branchId.toLowerCase());
  if (!context) return false;
  const team = await loadBranchTeam(client, branchId.toLowerCase(), context.supervisors);
  return team.some((item) => item.id === userId.toLowerCase());
}

/** One member of the branch team; null when the person is not on this branch's team. */
export async function loadBranchPerson(branchParam: string, userParam: string): Promise<ProfileResult<BranchPerson>> {
  const branchId = branchParam.toLowerCase();
  const userId = userParam.toLowerCase();
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  if (!UUID.test(branchId) || !UUID.test(userId)) return { ok: true, value: null };
  try {
    const client = createSupabaseAdminClient();
    const context = await branchContext(client, branchId);
    if (!context) return { ok: true, value: null };
    const team = await loadBranchTeam(client, branchId, context.supervisors);
    const member = team.find((item) => item.id === userId);
    if (!member) return { ok: true, value: null };

    const [account, picked, shifts, vehicles, trips, tasks] = await Promise.all([
      client.auth.admin.getUserById(userId),
      loadPersonShift(userId).catch((error: unknown) => { reportAvailabilityError("branchPerson", error); return null; }),
      listWorkShifts().catch((error: unknown) => { reportAvailabilityError("branchPersonShifts", error); return null; }),
      client.from("vehicles").select("id,plate_number,description,status,branch_id,branch:branches(name)").eq("supervisor_id", userId).order("plate_number").limit(HISTORY_LIMIT),
      client.from("trips").select("id,trip_number,destination,started_at,ended_at,vehicle:vehicles(plate_number)").eq("driver_id", userId).order("created_at", { ascending: false }).limit(HISTORY_LIMIT),
      client.from("worker_work_reports").select("id,title,task_type,task_type_names,status,rating,completed_at,created_at,vehicle:vehicles(plate_number)").eq("worker_id", userId).order("created_at", { ascending: false }).limit(HISTORY_LIMIT),
    ]);
    if (account.error && account.error.status !== 404) throw new Error(`person failed (${account.error.code})`);
    if (vehicles.error || trips.error || tasks.error) throw new Error(`person history failed (${vehicles.error?.code ?? trips.error?.code ?? tasks.error?.code})`);
    const user = account.data?.user as AuthUser | undefined;
    const systemRole = user ? resolveRoleFromAppMetadata(user.app_metadata) : null;
    const profile = user ? readAccountProfile(user.user_metadata) : null;
    const contactPhone = user?.app_metadata?.contact_phone;
    const heldPhone = [user?.phone, contactPhone, profile?.phone].find((value): value is string => typeof value === "string" && value.trim() !== "");
    const isWorker = systemRole === "worker";
    const taskRows = (tasks.data ?? []) as unknown as { id: string; title: string | null; task_type: TaskType | null; task_type_names: TaskTypeNames | null; status: WorkStatus; rating: number | null; completed_at: string | null; created_at: string; vehicle: { plate_number: string } | null }[];
    const rating = isWorker ? (await loadRatings(client, [userId])).get(userId) ?? null : null;

    return {
      ok: true,
      value: {
        branchId,
        branchName: context.name,
        member,
        systemRole,
        homeBranchId: user ? serverBranchId(user.app_metadata) : null,
        age: profile?.age ?? null,
        phone: heldPhone ? formatPhone(heldPhone) : null,
        email: user?.email && !isInternalEmail(user.email) ? user.email : null,
        shiftId: picked?.id ?? null,
        shiftNames: picked?.names ?? null,
        shift: profile?.shift ?? null,
        shifts,
        rating,
        vehicles: ((vehicles.data ?? []) as unknown as { id: string; plate_number: string; description: string | null; status: string; branch_id: string | null; branch: { name: string } | null }[])
          .map((row) => ({ id: row.id, plate: row.plate_number, description: row.description, status: row.status, branchId: row.branch_id, branchName: row.branch?.name ?? null })),
        trips: ((trips.data ?? []) as unknown as { id: string; trip_number: number | null; destination: string | null; started_at: string | null; ended_at: string | null; vehicle: { plate_number: string } | null }[])
          .map((row) => ({ id: row.id, number: row.trip_number === null ? null : Number(row.trip_number), plate: row.vehicle?.plate_number ?? null, destination: row.destination, startedAt: row.started_at, endedAt: row.ended_at })),
        tasks: isWorker || taskRows.length > 0
          ? taskRows.map((row) => ({ id: row.id, title: row.title, taskType: row.task_type, taskTypeNames: row.task_type_names, plate: row.vehicle?.plate_number ?? null, status: row.status, rating: row.rating, completedAt: row.completed_at, createdAt: row.created_at }))
          : null,
      },
    };
  } catch (error) {
    logError("person", error);
    return { ok: false, reason: "unavailable" };
  }
}

export type BranchPersonTask = Readonly<{ branchId: string; member: BranchTeamMember; report: WorkReport }>;

/** One recorded task of a branch team member, read-only; null when the person is not on the team or the task is not theirs. */
export async function loadBranchPersonTask(branchParam: string, userParam: string, taskParam: string): Promise<ProfileResult<BranchPersonTask>> {
  const [branchId, userId, taskId] = [branchParam, userParam, taskParam].map((id) => id.toLowerCase());
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  if (![branchId, userId, taskId].every((id) => UUID.test(id))) return { ok: true, value: null };
  try {
    const client = createSupabaseAdminClient();
    const context = await branchContext(client, branchId);
    if (!context) return { ok: true, value: null };
    const member = (await loadBranchTeam(client, branchId, context.supervisors)).find((item) => item.id === userId);
    const report = member ? await loadPersonReport(userId, taskId) : null;
    return { ok: true, value: member && report ? { branchId, member, report } : null };
  } catch (error) {
    logError("personTask", error);
    return { ok: false, reason: "unavailable" };
  }
}

export type BranchVehicleProfile = Readonly<{ branchId: string; branchName: string; detail: VehicleDetail; showMoney: boolean }>;

/** One vehicle of the branch, with the same record Follow-up sees; null when it is not this branch's vehicle. */
export async function loadBranchVehicle(branchParam: string, vehicleParam: string): Promise<ProfileResult<BranchVehicleProfile>> {
  const branchId = branchParam.toLowerCase();
  const vehicleId = vehicleParam.toLowerCase();
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  if (!UUID.test(branchId) || !UUID.test(vehicleId)) return { ok: true, value: null };
  try {
    const client = createSupabaseAdminClient();
    const [branch, vehicle] = await Promise.all([
      client.from("branches").select("name").eq("id", branchId).maybeSingle(),
      client.from("vehicles").select("branch_id").eq("id", vehicleId).maybeSingle(),
    ]);
    if (branch.error || vehicle.error) throw new Error(`vehicle lookup failed (${branch.error?.code ?? vehicle.error?.code})`);
    const branchName = (branch.data as { name: string } | null)?.name;
    if (!branchName || (vehicle.data as { branch_id: string | null } | null)?.branch_id !== branchId) return { ok: true, value: null };
    const showMoney = hasPermission(auth.user.role, "reports:financial");
    const detail = await loadVehicleDetail({ id: auth.user.id, showMoney, travelers: travelerRolesFor(auth.user.role), role: auth.user.role }, vehicleId);
    return { ok: true, value: detail ? { branchId, branchName, detail, showMoney } : null };
  } catch (error) {
    logError("vehicle", error);
    return { ok: false, reason: "unavailable" };
  }
}
