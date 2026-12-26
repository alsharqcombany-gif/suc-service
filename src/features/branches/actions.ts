"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize } from "@/features/auth/session";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid, parseBranchInput, sameName, supervisorTakenBy, toggledStatus, type BranchFormError, type BranchInput } from "./model";
import { BranchStoreError, fetchMaintenanceCenters, fetchSupervisorOptions, reportBranchError } from "./server";

export type BranchFormState = Readonly<{ error?: BranchFormError; done?: "created" | "updated"; nonce?: number }> | undefined;
export type BranchStatusState = Readonly<{ error?: BranchFormError; done?: "activated" | "deactivated" | "deleted"; nonce?: number }> | undefined;

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function readLocale(formData: FormData): Locale {
  const value = read(formData, "locale");
  return isLocale(value) ? value : defaultLocale;
}

/** Maps a Postgres/PostgREST failure to a form error without exposing its message. */
function errorFromStore(error: unknown): BranchFormError {
  if (!(error instanceof BranchStoreError)) return "failed";
  if (error.code === "stale") return "conflict";
  if (error.code === "23505") return "duplicate";
  // Raised by the branch supervisor trigger when the supervisor already leads another branch.
  if (error.code === "23P01") return "supervisorTaken";
  if (error.code === "42501") return "forbidden";
  if (error.code === "23514" || error.code === "23502" || error.code === "22P02") return "invalid";
  if (error.code === "23503") return "invalid";
  return "failed";
}

/**
 * The workshop the branch form names. An existing workshop with that name is linked.
 * A new name on a branch that already has a workshop renames that same workshop
 * (same id, so cards, trips and history stay attached; v3 brief §5); only a branch
 * with no workshop yet gets a new one. Clearing the field unlinks, never deletes.
 */
async function resolveMaintenanceCenter(client: SupabaseClient, name: string | null, branchId: string | null, expectedUpdatedAt: string | null): Promise<string | null> {
  if (name === null) return null;
  const find = async () => (await fetchMaintenanceCenters(client)).find((center) => sameName(center.name, name))?.id ?? null;
  const existing = await find();
  if (existing) return existing;

  if (branchId !== null) {
    // A stale form must not rename anything: the branch update below would be refused anyway.
    const current = await client.from("branches").select("maintenance_center_id").eq("id", branchId).eq("updated_at", expectedUpdatedAt ?? "").maybeSingle();
    if (current.error) throw new BranchStoreError("readCenter", current.error.code);
    if (!current.data) throw new BranchStoreError("readCenter", "stale");
    const currentId = (current.data as { maintenance_center_id: string | null } | null)?.maintenance_center_id ?? null;
    if (currentId !== null) {
      const { data, error } = await client.from("maintenance_centers").update({ name }).eq("id", currentId).select("id");
      if (!error && (data ?? []).length === 1) return currentId;
      if (error?.code === "23505") {
        const taken = await find();
        if (taken) return taken;
      }
      throw new BranchStoreError("renameCenter", error?.code);
    }
  }

  const { data, error } = await client.from("maintenance_centers").insert({ name }).select("id").single();
  if (!error && data) return (data as { id: string }).id;
  if (error?.code === "23505") {
    const created = await find();
    if (created) return created;
  }
  throw new BranchStoreError("createCenter", error?.code);
}

/**
 * The chosen supervisor may lead this branch: a Maintenance Supervisor account
 * who leads no other branch (one supervisor per branch, user rule 2026-12-13).
 * A branch may keep the supervisor it already has, so an existing assignment is
 * never undone by an unrelated edit; the database trigger applies the same rule.
 */
async function validateSupervisor(client: SupabaseClient, branch: BranchInput): Promise<"ok" | "invalid" | "taken"> {
  if (branch.supervisorId === null) return "ok";
  if (branch.id !== null) {
    const { data, error } = await client.from("branches").select("supervisor_id").eq("id", branch.id).maybeSingle();
    if (error) throw new BranchStoreError("readSupervisor", error.code);
    if ((data as { supervisor_id: string | null } | null)?.supervisor_id === branch.supervisorId) return "ok";
  }
  const options = await fetchSupervisorOptions(client);
  // A former supervisor may stay on a branch they already lead (above), but cannot be newly assigned.
  if (!options.some((candidate) => candidate.id === branch.supervisorId && candidate.assignable)) return "invalid";
  const { data, error } = await client.from("branches").select("id,supervisor_id").eq("supervisor_id", branch.supervisorId).limit(10);
  if (error) throw new BranchStoreError("readSupervisor", error.code);
  const others = ((data ?? []) as { id: string; supervisor_id: string | null }[]).map((row) => ({ id: row.id, supervisorId: row.supervisor_id }));
  return supervisorTakenBy(others, branch.supervisorId, branch.id) ? "taken" : "ok";
}

/** Create (no id) or edit (id + the `updated_at` the form was loaded with) a branch. */
export async function saveBranch(_state: BranchFormState, formData: FormData): Promise<BranchFormState> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { error: "forbidden", nonce: Date.now() };

  const parsed = parseBranchInput({
    id: read(formData, "id"),
    name: read(formData, "name"),
    status: read(formData, "status"),
    supervisorId: read(formData, "supervisorId"),
    maintenanceCenterName: read(formData, "workshop"),
    expectedUpdatedAt: read(formData, "updatedAt"),
  });
  if ("error" in parsed) return { error: parsed.error, nonce: Date.now() };
  const branch = parsed.branch;

  try {
    const client = await createSupabaseServerClient();
    const supervisor = await validateSupervisor(client, branch);
    if (supervisor !== "ok") return { error: supervisor === "taken" ? "supervisorTaken" : "invalidSupervisor", nonce: Date.now() };
    const maintenanceCenterId = await resolveMaintenanceCenter(client, branch.maintenanceCenterName, branch.id, branch.expectedUpdatedAt);
    // No region: a branch belongs to all regions of the Kingdom (user decision 2026-12-26), the column's default.
    const values = {
      name: branch.name,
      status: branch.status,
      supervisor_id: branch.supervisorId,
      maintenance_center_id: maintenanceCenterId,
    };

    if (branch.id === null) {
      const { error } = await client.from("branches").insert(values).select("id").single();
      if (error) throw new BranchStoreError("insert", error.code);
    } else {
      // Only applies if nobody changed the row since the form was opened.
      const { data, error } = await client
        .from("branches")
        .update(values)
        .eq("id", branch.id)
        .eq("updated_at", branch.expectedUpdatedAt as string)
        .select("id");
      if (error) throw new BranchStoreError("update", error.code);
      if ((data ?? []).length !== 1) return { error: "conflict", nonce: Date.now() };
    }
  } catch (error) {
    const formError = errorFromStore(error);
    if (formError === "failed") reportBranchError("save", error);
    return { error: formError, nonce: Date.now() };
  }

  revalidatePath(`/${readLocale(formData)}/admin/branches`);
  return { done: branch.id === null ? "created" : "updated", nonce: Date.now() };
}

/** Activate or deactivate a branch. A branch that is in use is deactivated rather than deleted (`deleteBranch`). */
export async function setBranchActive(_state: BranchStatusState, formData: FormData): Promise<BranchStatusState> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { error: "forbidden", nonce: Date.now() };

  const id = read(formData, "id");
  const expectedUpdatedAt = read(formData, "updatedAt");
  const activeValue = read(formData, "active");
  if (!isUuid(id) || Number.isNaN(Date.parse(expectedUpdatedAt)) || (activeValue !== "true" && activeValue !== "false")) {
    return { error: "invalid", nonce: Date.now() };
  }
  const active = activeValue === "true";

  try {
    const client = await createSupabaseServerClient();
    let query = client
      .from("branches")
      .update({ status: toggledStatus(active) })
      .eq("id", id)
      .eq("updated_at", expectedUpdatedAt);
    // Activation applies only to inactive branches; deactivation only to active ones.
    query = active ? query.eq("status", "inactive") : query.neq("status", "inactive");
    const { data, error } = await query.select("id");
    if (error) throw new BranchStoreError("setActive", error.code);
    if ((data ?? []).length !== 1) return { error: "conflict", nonce: Date.now() };
  } catch (error) {
    const formError = errorFromStore(error);
    if (formError === "failed") reportBranchError("setActive", error);
    return { error: formError, nonce: Date.now() };
  }

  revalidatePath(`/${readLocale(formData)}/admin/branches`);
  return { done: active ? "activated" : "deactivated", nonce: Date.now() };
}

/**
 * Delete a branch (user request 2026-12-13). Only a branch nothing uses can be
 * deleted: no vehicles, maintenance cards, tasks, Vault entries, delays, task
 * types, trips, conversations, or accounts held on it. Anything else is
 * refused with "inUse" so history is never lost; such a branch is deactivated
 * instead. `delete_branch()` (migration 20261213160000) checks the caller's
 * role, the references, and the `updated_at` the page was loaded with, in one
 * transaction.
 */
export async function deleteBranch(_state: BranchStatusState, formData: FormData): Promise<BranchStatusState> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { error: "forbidden", nonce: Date.now() };

  const id = read(formData, "id");
  const expectedUpdatedAt = read(formData, "updatedAt");
  if (!isUuid(id) || Number.isNaN(Date.parse(expectedUpdatedAt))) return { error: "invalid", nonce: Date.now() };

  try {
    const client = await createSupabaseServerClient();
    const { data, error } = await client.rpc("delete_branch", { p_branch: id, p_expected_updated_at: expectedUpdatedAt });
    if (error) throw new BranchStoreError("delete", error.code);
    const outcome = typeof data === "string" ? data : "";
    if (outcome === "in_use") return { error: "inUse", nonce: Date.now() };
    if (outcome === "conflict" || outcome === "not_found") return { error: "conflict", nonce: Date.now() };
    if (outcome === "forbidden") return { error: "forbidden", nonce: Date.now() };
    if (outcome !== "deleted") throw new BranchStoreError("delete", "unexpected");
  } catch (error) {
    const formError = errorFromStore(error);
    if (formError === "failed") reportBranchError("delete", error);
    return { error: formError, nonce: Date.now() };
  }

  revalidatePath(`/${readLocale(formData)}/admin/branches`);
  return { done: "deleted", nonce: Date.now() };
}
