import "server-only";
import { authorize } from "@/features/auth/session";
import { displayNames } from "@/features/tracking/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Vehicles and team of one branch for the Admin branch page. `vehicles` and
 * `maintenance_cards` are server-only tables, so this authorizes
 * `branches:manage` itself and then reads with the server client.
 */

export type BranchVehicleCard = Readonly<{ number: number; stage: string; priority: string; dueAt: string | null }>;

export type BranchVehicle = Readonly<{
  id: string;
  plate: string;
  description: string | null;
  status: string;
  supervisor: string | null;
  updatedAt: string;
  card: BranchVehicleCard | null;
}>;

export type BranchTeamMember = Readonly<{ id: string; name: string; branchSupervisor: boolean; vehicles: number }>;

export type BranchDetail = Readonly<{ vehicles: BranchVehicle[]; team: BranchTeamMember[] }>;

type VehicleRow = { id: string; plate_number: string; description: string | null; status: string; supervisor_id: string | null; updated_at: string };
type CardRow = { vehicle_id: string; card_number: number; stage: string; priority: string; due_at: string | null };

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
    const cards = vehicleRows.length === 0 ? { data: [], error: null } : await client
      .from("maintenance_cards")
      .select("vehicle_id,card_number,stage,priority,due_at")
      .in("vehicle_id", vehicleRows.map((row) => row.id))
      .eq("status", "open");
    if (cards.error) throw new Error(`branch cards failed (${cards.error.code})`);
    const cardByVehicle = new Map(((cards.data ?? []) as CardRow[]).map((row) => [row.vehicle_id, row]));

    const branchSupervisor = (branch.data as { supervisor_id: string | null } | null)?.supervisor_id ?? null;
    const ids = [...new Set([branchSupervisor, ...vehicleRows.map((row) => row.supervisor_id)].filter((id): id is string => id !== null))];
    const names = await displayNames(client, ids);
    const name = (id: string | null) => (id ? names.get(id)?.name ?? "—" : null);

    const team = ids.map((id) => ({
      id,
      name: name(id) ?? "—",
      branchSupervisor: id === branchSupervisor,
      vehicles: vehicleRows.filter((row) => row.supervisor_id === id).length,
    })).sort((a, b) => Number(b.branchSupervisor) - Number(a.branchSupervisor) || b.vehicles - a.vehicles);

    return {
      ok: true,
      detail: {
        team,
        vehicles: vehicleRows.map((row) => {
          const card = cardByVehicle.get(row.id);
          return {
            id: row.id,
            plate: row.plate_number,
            description: row.description,
            status: row.status,
            supervisor: name(row.supervisor_id),
            updatedAt: row.updated_at,
            card: card ? { number: card.card_number, stage: card.stage, priority: card.priority, dueAt: card.due_at } : null,
          };
        }),
      },
    };
  } catch (error) {
    console.error(JSON.stringify({ level: "error", source: "branches:detail", message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
    return { ok: false, reason: "unavailable" };
  }
}
