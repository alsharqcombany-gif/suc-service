import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isBuiltinFaultType, sortFaultCategories, type FaultCategory, type FaultDays, type FaultType, type FaultTypeError, type FaultTypeNames } from "./fault-types";

/**
 * Fault categories (`maintenance_fault_types`, migration 20261213180000).
 * Server-only table. Reads serve the card forms (callers authorize
 * `maintenance:manage`) and the Admin Settings; changes are authorized
 * `fault-types:manage` by the actions.
 */

export class FaultTypeStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`fault types ${operation} failed (${code ?? "unknown"})`);
    this.name = "FaultTypeStoreError";
    this.code = code;
  }
}

export function reportFaultTypeError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `fault-types:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

const COLUMNS = "key,builtin,names,min_days,min_hours,max_days,default_days,supervisor_chooses,hidden,created_at,updated_at";

type Row = {
  key: FaultType; builtin: boolean; names: FaultTypeNames | null; min_days: number; min_hours: number | null; max_days: number; default_days: number;
  supervisor_chooses: boolean; hidden: boolean; created_at: string; updated_at: string;
};

const toCategory = (row: Row): FaultCategory => ({
  key: row.key, builtin: row.builtin, names: row.names, minDays: row.min_days, minHours: row.min_hours, maxDays: row.max_days, defaultDays: row.default_days,
  supervisorChooses: row.supervisor_chooses, hidden: row.hidden, updatedAt: row.updated_at,
});

/** Every category, built-in first, hidden ones included. */
export async function listFaultCategories(): Promise<FaultCategory[]> {
  const { data, error } = await createSupabaseAdminClient().from("maintenance_fault_types").select(COLUMNS).limit(500);
  if (error) throw new FaultTypeStoreError("list", error.code);
  return sortFaultCategories((data ?? []) as Row[], (row) => row.created_at).map(toCategory);
}

export async function getFaultCategory(key: FaultType): Promise<FaultCategory | null> {
  const { data, error } = await createSupabaseAdminClient().from("maintenance_fault_types").select(COLUMNS).eq("key", key).maybeSingle();
  if (error) throw new FaultTypeStoreError("get", error.code);
  return data ? toCategory(data as Row) : null;
}

const daysColumns = (days: FaultDays) => ({ min_days: days.minDays, min_hours: days.minHours, max_days: days.maxDays, default_days: days.defaultDays, supervisor_chooses: days.supervisorChooses });

/** Adds a category that new cards can use right away. */
export async function createFaultCategory(adminId: string, names: FaultTypeNames, days: FaultDays): Promise<{ ok: true } | { ok: false; error: FaultTypeError }> {
  const key = `custom_${randomUUID().replaceAll("-", "")}`;
  const { error } = await createSupabaseAdminClient().from("maintenance_fault_types")
    .insert({ key, builtin: false, names, hidden: false, ...daysColumns(days), created_by: adminId, updated_by: adminId });
  if (error) {
    if (error.code === "23514") return { ok: false, error: "invalidDays" };
    throw new FaultTypeStoreError("create", error.code);
  }
  return { ok: true };
}

/**
 * Changes a category's days and the Supervisor's choice; an added category's
 * names too. Cards already created keep their expected completion date.
 */
export async function updateFaultCategory(adminId: string, key: FaultType, days: FaultDays, names: FaultTypeNames | null): Promise<{ ok: true } | { ok: false; error: FaultTypeError }> {
  if (isBuiltinFaultType(key) ? names !== null : names === null) return { ok: false, error: "invalidNames" };
  const { data, error } = await createSupabaseAdminClient().from("maintenance_fault_types")
    .update({ ...daysColumns(days), ...(names ? { names } : {}), updated_by: adminId }).eq("key", key).select("key");
  if (error) {
    if (error.code === "23514") return { ok: false, error: "invalidDays" };
    throw new FaultTypeStoreError("update", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Hides a category from new cards or shows it again; cards keep their category. */
export async function setFaultCategoryHidden(adminId: string, key: FaultType, hidden: boolean): Promise<{ ok: true } | { ok: false; error: FaultTypeError }> {
  const { data, error } = await createSupabaseAdminClient().from("maintenance_fault_types").update({ hidden, updated_by: adminId }).eq("key", key).select("key");
  if (error) throw new FaultTypeStoreError("hide", error.code);
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}

/** Deletes an added category that no card uses (the database refuses otherwise). */
export async function deleteFaultCategory(key: FaultType): Promise<{ ok: true } | { ok: false; error: FaultTypeError }> {
  if (isBuiltinFaultType(key)) return { ok: false, error: "builtin" };
  const { data, error } = await createSupabaseAdminClient().from("maintenance_fault_types").delete().eq("key", key).eq("builtin", false).select("key");
  if (error) {
    if (error.code === "23503") return { ok: false, error: "inUse" };
    throw new FaultTypeStoreError("delete", error.code);
  }
  return (data ?? []).length > 0 ? { ok: true } : { ok: false, error: "notFound" };
}
