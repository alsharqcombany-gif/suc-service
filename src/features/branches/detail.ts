import "server-only";
import { authorize } from "@/features/auth/session";
import { hasPermission } from "@/features/auth/permissions";
import { displayNames } from "@/features/tracking/server";
import { listBranchAssignments, loadBranchTeam, reportAssignmentError, type BranchTeamMember } from "@/features/assignments/server";
import type { AssignedTask } from "@/features/assignments/model";
import { listTaskTypeOptions, reportWorkError } from "@/features/work/server";
import type { TaskTypeOption } from "@/features/work/model";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadRatings, type PersonRating } from "./profiles";

/**
 * Vehicles and team of one branch for the Admin branch page. `vehicles` and
 * `maintenance_cards` are server-only tables, so this authorizes
 * `branches:manage` itself and then reads with the server client.
 */

export type BranchVehicleCard = Readonly<{ number: number; stage: string; priority: string; dueAt: string | null; centerName: string | null }>;

export type BranchVehicle = Readonly<{
  id: string;
  plate: string;
  description: string | null;
  status: string;
  supervisor: string | null;
  updatedAt: string;
  card: BranchVehicleCard | null;
}>;

export type { BranchTeamMember };

/**
 * `assignments` and `taskTypes` are loaded only for `tasks:assign` (null
 * otherwise, or when they could not be loaded).
 */
export type BranchDetail = Readonly<{
  vehicles: BranchVehicle[];
  team: BranchTeamMember[];
  /** Worker ratings by team member id (average of rated tasks); members without one are absent. */
  ratings: Readonly<Record<string, PersonRating>>;
  canAssign: boolean;
  assignments: AssignedTask[] | null;
  taskTypes: TaskTypeOption[] | null;
}>;

type VehicleRow = { id: string; plate_number: string; description: string | null; status: string; supervisor_id: string | null; updated_at: string };
type CardRow = { vehicle_id: string; card_number: number; stage: string; priority: string; due_at: string | null; center: { name: string } | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadBranchDetail(branchId: string): Promise<{ ok: true; detail: BranchDetail } | { ok: false; reason: "forbidden" | "unavailable" }> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  if (!UUID.test(branchId)) return { ok: false, reason: "unavailable" };
  try {
    const client = createSupabaseAdminClient();
    const [branch, vehicles] = await Promise.all([
      client.from("branches").select("supervisor_id").eq("id", branchId).maybeSingle(),
      client.from("vehicles").select("id,plate_number,description,status,supervisor_id,updated_at").eq("branch_id", branchId).order("plate_number").limit(1000),
    ]);
    if (branch.error || vehicles.error) throw new Error(`branch detail failed (${branch.error?.code ?? vehicles.error?.code})`);
    const vehicleRows = (vehicles.data ?? []) as VehicleRow[];
    // In chunks: a branch with hundreds of vehicles does not fit in one request.
    const cards = await inChunks(vehicleRows.map((row) => row.id), (chunk) => client
      .from("maintenance_cards")
      .select("vehicle_id,card_number,stage,priority,due_at,center:maintenance_centers(name)")
      .in("vehicle_id", chunk)
      .eq("status", "open"));
    if (cards.error) throw new Error(`branch cards failed (${cards.error.code})`);
    const cardByVehicle = new Map((cards.data as unknown as CardRow[]).map((row) => [row.vehicle_id, row]));

    const branchSupervisor = (branch.data as { supervisor_id: string | null } | null)?.supervisor_id ?? null;
    const supervisorIds = [...new Set(vehicleRows.map((row) => row.supervisor_id).filter((id): id is string => id !== null))];
    const canAssign = hasPermission(auth.user.role, "tasks:assign");
    // Team: supervisors of the branch and its vehicles, plus Supervisors, Workers, and Drivers of this branch (2026-12-09).
    const [names, team, assignments, taskTypes] = await Promise.all([
      displayNames(client, supervisorIds),
      loadBranchTeam(client, branchId, { branch: branchSupervisor, vehicles: vehicleRows.map((row) => row.supervisor_id) }),
      canAssign ? listBranchAssignments(branchId).catch((error: unknown) => { reportAssignmentError("branchList", error); return null; }) : Promise.resolve(null),
      canAssign ? listTaskTypeOptions(branchId).catch((error: unknown) => { reportWorkError("types", error); return null; }) : Promise.resolve(null),
    ]);
    const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : null);
    const workerIds = team.filter((member) => member.role === "worker").map((member) => member.id);
    const ratings = Object.fromEntries(await loadRatings(client, workerIds));

    return {
      ok: true,
      detail: {
        team,
        ratings,
        canAssign,
        assignments,
        taskTypes,
        vehicles: vehicleRows.map((row) => {
          const card = cardByVehicle.get(row.id);
          return {
            id: row.id,
            plate: row.plate_number,
            description: row.description,
            status: row.status,
            supervisor: name(row.supervisor_id),
            updatedAt: row.updated_at,
            card: card ? { number: card.card_number, stage: card.stage, priority: card.priority, dueAt: card.due_at, centerName: card.center?.name ?? null } : null,
          };
        }),
      },
    };
  } catch (error) {
    console.error(JSON.stringify({ level: "error", source: "branches:detail", message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
    return { ok: false, reason: "unavailable" };
  }
}
