import "server-only";
import type { BranchOption } from "@/data/branch-directory";
import { loadAccountState, reportAccountError } from "@/features/accounts/server";
import type { AccountState } from "@/features/accounts/model";
import { loadBranchOptions } from "@/features/branches/server";
import { displayNames } from "@/features/tracking/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * What the Admin's "Edit / Remove / Suspend / Delete" controls on a branch team member's profile need
 * (user request 2026-12-23). Read only after the page checked `accounts:manage`.
 */

export type BranchVehicleChoice = Readonly<{ id: string; plate: string; supervisorId: string | null; supervisorName: string | null }>;

export type PersonManagement = Readonly<{
  /** null: active; also null when it could not be read (`accountUnknown`). */
  account: AccountState | null;
  accountUnknown: boolean;
  /** Active branches the person can be moved to; null when they could not be loaded. */
  branches: readonly BranchOption[] | null;
  /** This branch's vehicles (for a Maintenance Supervisor only); null when not offered or not loaded. */
  vehicles: readonly BranchVehicleChoice[] | null;
}>;

export async function loadPersonManagement(branchId: string, userId: string, supervisor: boolean): Promise<PersonManagement> {
  const [account, branches, vehicles] = await Promise.all([
    loadAccountState(userId).then((value) => ({ value, unknown: false }), (error: unknown) => { reportAccountError("state", error); return { value: null, unknown: true }; }),
    loadBranchOptions().then((result) => (result.ok ? result.options : null)),
    supervisor ? loadBranchVehicles(branchId).catch((error: unknown) => { reportAccountError("vehicles", error); return null; }) : Promise.resolve(null),
  ]);
  return { account: account.value, accountUnknown: account.unknown, branches, vehicles };
}

async function loadBranchVehicles(branchId: string): Promise<BranchVehicleChoice[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("vehicles").select("id,plate_number,supervisor_id").eq("branch_id", branchId).order("plate_number").limit(1000);
  if (error) throw new Error(`branch vehicles failed (${error.code})`);
  const rows = (data ?? []) as { id: string; plate_number: string; supervisor_id: string | null }[];
  const names = await displayNames(client, rows.map((row) => row.supervisor_id).filter((id): id is string => Boolean(id)));
  return rows.map((row) => ({ id: row.id, plate: row.plate_number, supervisorId: row.supervisor_id, supervisorName: row.supervisor_id ? names.get(row.supervisor_id)?.name ?? null : null }));
}
