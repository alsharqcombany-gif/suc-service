"use server";

import { revalidatePath } from "next/cache";
import { accountErrorOf, type AccountError } from "@/features/accounts/model";
import { loadAccountResponsibilities } from "@/features/accounts/server";
import { isAssignableRole, type AssignableRole } from "@/features/auth/accounts";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { authorize, serverBranchId } from "@/features/auth/session";
import { findShiftChoice } from "@/features/availability/model";
import { listWorkShifts, pickShift } from "@/features/availability/server";
import { isBranchTeamMember } from "@/features/branches/profiles";
import { loadBranchOptions } from "@/features/branches/server";
import { isUuid } from "@/features/maintenance/model";
import { defaultLocale } from "@/i18n/config";
import { profileBranchRule, SAKAKA_ALL_BRANCHES_LABEL } from "@/lib/roles";
import { inChunks } from "@/lib/supabase/in-chunks";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * The Admin edits a branch team member's work data, or removes them from the branch (user request
 * 2026-12-23). Work data only: their role (user request 2026-12-30), branch, shift and supervised vehicles.
 * Personal data (name, age, phone, email, ID) stays the person's.
 *
 * `accounts:manage` (Admin only). Every check is repeated here; the page's choices are not trusted.
 * The steps are separate writes (the branch lives in Auth metadata): everything is validated first,
 * then the shift, the vehicles and the branch are written; a failure part-way is reported as `failed`
 * and the page shows what was saved. A new role and its branch are one database transaction, which checks
 * everything again and signs the person out (`account_set_role`, migration 20261230210000).
 */

export type PersonWorkError =
  | "forbidden" | "notOnTeam" | "invalidBranch" | "invalidShift" | "invalidVehicles"
  | "openWork" | "leadsBranch" | "vehiclesElsewhere" | "stillSupervises" | "notRemovable" | "failed" | AccountError;
export type PersonWorkResult = { ok: true; movedTo?: string | null } | { ok: false; error: PersonWorkError };

type Admin = ReturnType<typeof createSupabaseAdminClient>;
type AuthUser = { id: string; app_metadata?: Record<string, unknown>; user_metadata?: Record<string, unknown> };

function report(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `branches:person:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

async function readUser(client: Admin, userId: string): Promise<AuthUser | null> {
  const { data, error } = await client.auth.admin.getUserById(userId);
  if (error) {
    if (error.status === 404) return null;
    throw new Error(`user failed (${error.code})`);
  }
  return (data.user as AuthUser | null) ?? null;
}

/** Open work that keeps a person on their branch: assigned tasks not completed, a trip or a task in progress. */
async function hasOpenWork(userId: string): Promise<boolean> {
  const open = await loadAccountResponsibilities(userId);
  return open.tasks + open.trips + open.work > 0;
}

/** The person's home branch, written where the app reads it: `app_metadata.branch_id` and their saved profile. */
async function setHomeBranch(client: Admin, user: AuthUser, branch: { id: string; name: string } | null) {
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>;
  const saved = metadata.profile;
  if (saved && typeof saved === "object") {
    const profile = { ...(saved as Record<string, unknown>) };
    if (branch) { profile.branch = branch.name; profile.branchId = branch.id; } else { delete profile.branch; delete profile.branchId; }
    const update = await client.auth.admin.updateUserById(user.id, { user_metadata: { ...metadata, profile } });
    if (update.error) throw new Error(`profile branch failed (${update.error.code})`);
  }
  // app_metadata keys are merged; the role and other keys are kept. The person's next token carries it.
  const update = await client.auth.admin.updateUserById(user.id, { app_metadata: { branch_id: branch ? branch.id : null } });
  if (update.error) throw new Error(`branch failed (${update.error.code})`);
  // Their own open pages show the new branch at once (migration 20261224180000); the move itself is already saved.
  const told = await client.rpc("live_account_changed", { p_user: user.id });
  if (told.error) console.error(JSON.stringify({ level: "warn", source: "branches:person", message: "live signal not sent", code: told.error.code }));
}

function revalidate() {
  revalidatePath("/[locale]/admin/[section]/[id]", "page");
  revalidatePath("/[locale]/admin/[section]/[id]/[kind]/[itemId]", "page");
}

/**
 * `role`: the new role, or undefined to keep it. `branch`: a branch id, "" for none (only where a branch is optional), or undefined to keep it.
 * `shift`: the id of a `ShiftChoice`, or undefined to keep it. `vehicles`: the ids of this branch's vehicles the
 * person supervises (Maintenance Supervisors only), or undefined to keep them.
 */
export async function updatePersonWork(branchId: unknown, userId: unknown, input: { role?: unknown; branch?: unknown; shift?: unknown; vehicles?: unknown }): Promise<PersonWorkResult> {
  const auth = await authorize("accounts:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(branchId) || !isUuid(userId)) return { ok: false, error: "notOnTeam" };
  const pageBranch = branchId.toLowerCase();
  const person = userId.toLowerCase();
  try {
    if (!(await isBranchTeamMember(pageBranch, person))) return { ok: false, error: "notOnTeam" };
    const client = createSupabaseAdminClient();
    const user = await readUser(client, person);
    if (!user) return { ok: false, error: "notOnTeam" };
    const role = resolveRoleFromAppMetadata(user.app_metadata);
    if (!role) return { ok: false, error: "notOnTeam" };

    // ── Validate everything first ──
    let nextRole: AssignableRole | null = null;
    if (input.role !== undefined && input.role !== role) {
      // Never to or from Admin and Developer.
      if (!isAssignableRole(role) || !isAssignableRole(input.role)) return { ok: false, error: "invalidRole" };
      nextRole = input.role;
    }

    const shift = input.shift === undefined || input.shift === "" ? null
      : findShiftChoice(await listWorkShifts(), input.shift) ?? false;
    if (shift === false) return { ok: false, error: "invalidShift" };

    let vehicles: { take: string[]; release: string[] } | null = null;
    if (input.vehicles !== undefined) {
      if (role !== "supervisor" || !Array.isArray(input.vehicles) || input.vehicles.length > 1000 || !input.vehicles.every(isUuid)) return { ok: false, error: "invalidVehicles" };
      const wanted = new Set((input.vehicles as string[]).map((id) => id.toLowerCase()));
      const { data, error } = await client.from("vehicles").select("id,supervisor_id").eq("branch_id", pageBranch).limit(1000);
      if (error) throw new Error(`vehicles failed (${error.code})`);
      const rows = (data ?? []) as { id: string; supervisor_id: string | null }[];
      if ([...wanted].some((id) => !rows.some((row) => row.id === id))) return { ok: false, error: "invalidVehicles" };
      vehicles = {
        take: rows.filter((row) => wanted.has(row.id) && row.supervisor_id !== person).map((row) => row.id),
        release: rows.filter((row) => !wanted.has(row.id) && row.supervisor_id === person).map((row) => row.id),
      };
    }

    const rule = profileBranchRule(nextRole ?? role);
    const home = serverBranchId(user.app_metadata);
    let move: { id: string; name: string } | null | undefined;
    if (input.branch !== undefined && (rule === "required" || rule === "optional")) {
      const target = typeof input.branch === "string" ? input.branch.toLowerCase() : null;
      if (target === "") {
        // "No branch": only where a branch is optional; already none is no change.
        if (home !== null) {
          if (rule !== "optional") return { ok: false, error: "invalidBranch" };
          move = null;
        }
      } else if (target !== home) {
        const options = await loadBranchOptions();
        if (!options.ok) throw new Error(`branch options failed (${options.reason})`);
        const branch = options.options.find((option) => option.id === target);
        if (!branch) return { ok: false, error: "invalidBranch" };
        move = branch;
      }
    } else if (nextRole === null && input.branch !== undefined && typeof input.branch === "string" && input.branch.toLowerCase() !== (home ?? "")) {
      // Car Wash (every Sakaka branch) and office roles have no branch to choose.
      return { ok: false, error: "invalidBranch" };
    }

    if (nextRole !== null) {
      if (rule === "required" && !move && home === null) return { ok: false, error: "invalidBranch" };
      const open = await loadAccountResponsibilities(person);
      if (open.tasks + open.trips + open.work > 0) return { ok: false, error: "openWork" };
      if (open.branches > 0) return { ok: false, error: "leadsBranch" };
      // Vehicles belong to a Maintenance Supervisor: each is released in the form, or given to another first.
      if ((vehicles?.take.length ?? 0) > 0 || open.vehicles > (vehicles?.release.length ?? 0)) return { ok: false, error: "stillSupervises" };
      if (open.balance !== 0) return { ok: false, error: "balance" };
    } else if (move !== undefined) {
      if (await hasOpenWork(person)) return { ok: false, error: "openWork" };
      // A branch they lead stays theirs until the branch is given another supervisor.
      const led = await client.from("branches").select("id").eq("supervisor_id", person).limit(10);
      if (led.error) throw new Error(`led branches failed (${led.error.code})`);
      if (((led.data ?? []) as { id: string }[]).some((row) => row.id !== move?.id)) return { ok: false, error: "leadsBranch" };
      // Vehicles they keep must be in the new branch.
      const kept = await client.from("vehicles").select("id,branch_id").eq("supervisor_id", person).limit(1000);
      if (kept.error) throw new Error(`kept vehicles failed (${kept.error.code})`);
      const after = ((kept.data ?? []) as { id: string; branch_id: string }[])
        .filter((row) => !vehicles?.release.includes(row.id)).map((row) => row.branch_id)
        .concat(vehicles?.take.length ? [pageBranch] : []);
      if (after.some((id) => id !== move?.id)) return { ok: false, error: "vehiclesElsewhere" };
    }

    // ── Write ──
    if (shift) {
      if (!(await pickShift(person, shift, auth.user.id))) return { ok: false, error: "invalidShift" };
      await syncProfileShift(client, person, shift.shift.names[defaultLocale]);
    }
    // In chunks: hundreds of vehicles do not fit in one request. A failure part way is safe to save again.
    if (vehicles && vehicles.release.length > 0) {
      const { error } = await inChunks(vehicles.release, (chunk) => client.from("vehicles").update({ supervisor_id: null }).in("id", chunk).eq("supervisor_id", person));
      if (error) throw new Error(`release vehicles failed (${error.code})`);
    }
    if (vehicles && vehicles.take.length > 0) {
      const { error } = await inChunks(vehicles.take, (chunk) => client.from("vehicles").update({ supervisor_id: person }).in("id", chunk).eq("branch_id", pageBranch));
      if (error) throw new Error(`take vehicles failed (${error.code})`);
    }
    if (nextRole !== null) {
      const { data, error } = await client.rpc("account_set_role", {
        p_user: person, p_admin: auth.user.id, p_role: nextRole, p_branch: move ? move.id : home, p_all_sakaka: SAKAKA_ALL_BRANCHES_LABEL,
      });
      if (error) {
        const code = accountErrorOf(error.message);
        if (code === "failed") throw new Error(`role failed (${error.code})`);
        revalidate();
        return { ok: false, error: code };
      }
      revalidate();
      // The branch team lists Supervisors, Workers and Drivers: with another role they are no longer on it.
      return { ok: true, movedTo: rule === "required" ? (data as string | null) : null };
    }
    if (move !== undefined) await setHomeBranch(client, (await readUser(client, person)) ?? user, move);
    revalidate();
    return move === undefined ? { ok: true } : { ok: true, movedTo: move?.id ?? null };
  } catch (error) {
    report("update", error);
    revalidate();
    return { ok: false, error: "failed" };
  }
}

/** The shift text in the person's saved profile, kept in step (as their own profile form saves it). */
async function syncProfileShift(client: Admin, userId: string, name: string) {
  const user = await readUser(client, userId);
  const metadata = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const profile = metadata.profile;
  if (!user || !profile || typeof profile !== "object" || (profile as Record<string, unknown>).shift === name) return;
  const update = await client.auth.admin.updateUserById(userId, { user_metadata: { ...metadata, profile: { ...profile, shift: name } } });
  if (update.error) report("shiftProfile", new Error(update.error.code));
}

/**
 * Takes the person off this branch: they stop leading it and supervising its vehicles, and, when it is
 * their own branch, they are left without one (Car Wash keeps the Sakaka branches). Refused while they
 * have open work. The account itself stays active.
 */
export async function removePersonFromBranch(branchId: unknown, userId: unknown): Promise<PersonWorkResult> {
  const auth = await authorize("accounts:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(branchId) || !isUuid(userId)) return { ok: false, error: "notOnTeam" };
  const pageBranch = branchId.toLowerCase();
  const person = userId.toLowerCase();
  try {
    if (!(await isBranchTeamMember(pageBranch, person))) return { ok: false, error: "notOnTeam" };
    const client = createSupabaseAdminClient();
    const user = await readUser(client, person);
    if (!user) return { ok: false, error: "notOnTeam" };
    const role = resolveRoleFromAppMetadata(user.app_metadata);
    const clearsHome = serverBranchId(user.app_metadata) === pageBranch && role !== null && profileBranchRule(role) !== "allSakaka";
    const [leads, supervises] = await Promise.all([
      client.from("branches").select("id").eq("id", pageBranch).eq("supervisor_id", person).maybeSingle(),
      client.from("vehicles").select("id").eq("branch_id", pageBranch).eq("supervisor_id", person).limit(1),
    ]);
    if (leads.error || supervises.error) throw new Error(`supervision failed (${leads.error?.code ?? supervises.error?.code})`);
    const supervising = leads.data !== null || (supervises.data ?? []).length > 0;
    if (!clearsHome && !supervising) return { ok: false, error: "notRemovable" };
    if (await hasOpenWork(person)) return { ok: false, error: "openWork" };

    if (leads.data !== null) {
      const { error } = await client.from("branches").update({ supervisor_id: null }).eq("id", pageBranch).eq("supervisor_id", person);
      if (error) throw new Error(`branch supervisor failed (${error.code})`);
    }
    const released = await client.from("vehicles").update({ supervisor_id: null }).eq("branch_id", pageBranch).eq("supervisor_id", person);
    if (released.error) throw new Error(`vehicles failed (${released.error.code})`);
    if (clearsHome) await setHomeBranch(client, user, null);
    revalidate();
    return { ok: true, movedTo: null };
  } catch (error) {
    report("remove", error);
    revalidate();
    return { ok: false, error: "failed" };
  }
}
