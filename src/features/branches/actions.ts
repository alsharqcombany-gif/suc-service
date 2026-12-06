"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorize } from "@/features/auth/session";
import { defaultLocale, isLocale, type Locale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { isUuid, parseBranchInput, sameName, toggledStatus, type BranchFormError, type BranchInput } from "./model";
import { BranchStoreError, fetchMaintenanceCenters, fetchSupervisorOptions, reportBranchError } from "./server";

export type BranchFormState = Readonly<{ error?: BranchFormError; done?: "created" | "updated"; nonce?: number }> | undefined;
export type BranchStatusState = Readonly<{ error?: BranchFormError; done?: "activated" | "deactivated"; nonce?: number }> | undefined;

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
  if (error.code === "23505") return "duplicate";
  if (error.code === "42501") return "forbidden";
  if (error.code === "23514" || error.code === "23502" || error.code === "22P02") return "invalid";
  if (error.code === "23503") return "invalid";
  return "failed";
}

/** Finds a maintenance center by name (case-insensitive) or creates it. Race-safe via the unique index. */
async function resolveMaintenanceCenter(client: SupabaseClient, name: string | null): Promise<string | null> {
  if (name === null) return null;
  const find = async () => (await fetchMaintenanceCenters(client)).find((center) => sameName(center.name, name))?.id ?? null;
  const existing = await find();
  if (existing) return existing;
  const { data, error } = await client.from("maintenance_centers").insert({ name }).select("id").single();
  if (!error && data) return (data as { id: string }).id;
  if (error?.code === "23505") {
    const created = await find();
    if (created) return created;
  }
  throw new BranchStoreError("createCenter", error?.code);
}

async function validateSupervisor(client: SupabaseClient, branch: BranchInput): Promise<boolean> {
  if (branch.supervisorId === null) return true;
  const options = await fetchSupervisorOptions(client);
  const option = options.find((candidate) => candidate.id === branch.supervisorId);
  if (!option) return false;
  if (option.assignable) return true;
  // A former supervisor may stay on a branch they already lead, but cannot be newly assigned.
  if (branch.id === null) return false;
  const { data, error } = await client.from("branches").select("supervisor_id").eq("id", branch.id).maybeSingle();
  if (error) throw new BranchStoreError("readSupervisor", error.code);
  return (data as { supervisor_id: string | null } | null)?.supervisor_id === branch.supervisorId;
}

/** Create (no id) or edit (id + the `updated_at` the form was loaded with) a branch. */
export async function saveBranch(_state: BranchFormState, formData: FormData): Promise<BranchFormState> {
  const auth = await authorize("branches:manage");
  if (!auth.ok) return { error: "forbidden", nonce: Date.now() };

  const parsed = parseBranchInput({
    id: read(formData, "id"),
    name: read(formData, "name"),
    region: read(formData, "region"),
    status: read(formData, "status"),
    supervisorId: read(formData, "supervisorId"),
    maintenanceCenterName: read(formData, "workshop"),
    expectedUpdatedAt: read(formData, "updatedAt"),
  });
  if ("error" in parsed) return { error: parsed.error, nonce: Date.now() };
  const branch = parsed.branch;

  try {
    const client = await createSupabaseServerClient();
    if (!(await validateSupervisor(client, branch))) return { error: "invalidSupervisor", nonce: Date.now() };
    const maintenanceCenterId = await resolveMaintenanceCenter(client, branch.maintenanceCenterName);
    const values = {
      name: branch.name,
      region: branch.region,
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

/** Activate or deactivate a branch. Branches are never deleted; other records reference them. */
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
