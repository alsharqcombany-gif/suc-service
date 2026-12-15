import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { serverBranchOf } from "@/features/auth/server-branch";
import { displayNames } from "@/features/tracking/server";
import type { CarWash, CarWashError, CarWashInput, CarWashStatus } from "./model";

/**
 * Car washes storage (server-only table `car_washes`, migration
 * 20261215100000). Callers authorize `carwashes:manage` (Workers only) first.
 * Every read and write is limited to the caller's own server-held branch, read
 * from Auth on each call, never from the request; a car wash of another branch
 * is reported as not found. Only its creator edits or deactivates it.
 */

export class CarWashStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`car washes ${operation} failed (${code ?? "unknown"})`);
    this.name = "CarWashStoreError";
    this.code = code;
  }
}

export function reportCarWashError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `carWashes:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type Row = {
  id: string;
  branch_id: string;
  name: string;
  address: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  notes: string | null;
  status: CarWashStatus;
  created_by: string;
  created_at: string;
  updated_at: string;
};

const COLUMNS = "id,branch_id,name,address,contact_name,contact_phone,notes,status,created_by,created_at,updated_at";

export type CarWashesWorkspace = Readonly<{ carWashes: CarWash[]; branchName: string | null; hasBranch: boolean; generatedAt: string }>;

export type CarWashWrite<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: CarWashError }>;

function toCarWash(row: Row, viewerId: string, names: Map<string, { name: string }>): CarWash {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    notes: row.notes,
    status: row.status,
    createdBy: row.created_by,
    createdByName: names.get(row.created_by)?.name ?? "—",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    mine: row.created_by === viewerId,
  };
}

/** The car washes of the viewer's own branch (active and inactive). */
export async function loadCarWashes(viewerId: string): Promise<CarWashesWorkspace> {
  const client = createSupabaseAdminClient();
  const generatedAt = new Date().toISOString();
  const branchId = await serverBranchOf(client, viewerId);
  if (branchId === null) return { carWashes: [], branchName: null, hasBranch: false, generatedAt };
  const [rows, branch] = await Promise.all([
    client.from("car_washes").select(COLUMNS).eq("branch_id", branchId).order("name").limit(1000),
    client.from("branches").select("name").eq("id", branchId).maybeSingle(),
  ]);
  if (rows.error) throw new CarWashStoreError("list", rows.error.code);
  if (branch.error) throw new CarWashStoreError("branch", branch.error.code);
  const list = (rows.data ?? []) as Row[];
  const names = await displayNames(client, [...new Set(list.map((row) => row.created_by))]);
  return {
    carWashes: list.map((row) => toCarWash(row, viewerId, names)),
    branchName: (branch.data as { name: string } | null)?.name ?? null,
    hasBranch: true,
    generatedAt,
  };
}

function columns(input: CarWashInput) {
  return { name: input.name, address: input.address, contact_name: input.contactName, contact_phone: input.contactPhone, notes: input.notes };
}

function storeFailure(operation: string, code: string | undefined): CarWashError {
  if (code === "23505") return "duplicate";
  if (code === "23514" || code === "22P02" || code === "23502") return "invalid";
  throw new CarWashStoreError(operation, code);
}

/** Adds a car wash to the creator's own branch. */
export async function createCarWash(viewerId: string, input: CarWashInput): Promise<CarWashWrite<string>> {
  const client = createSupabaseAdminClient();
  const branchId = await serverBranchOf(client, viewerId);
  if (branchId === null) return { ok: false, error: "branch" };
  const branch = await client.from("branches").select("status").eq("id", branchId).maybeSingle();
  if (branch.error) throw new CarWashStoreError("branchStatus", branch.error.code);
  if (!branch.data || (branch.data as { status: string }).status === "inactive") return { ok: false, error: "branch" };
  const { data, error } = await client.from("car_washes").insert({ ...columns(input), branch_id: branchId, created_by: viewerId }).select("id").single();
  if (error || !data) return { ok: false, error: storeFailure("create", error?.code) };
  return { ok: true, value: (data as { id: string }).id };
}

/** The row if it is in the viewer's branch (else "not_found") and the viewer created it (else "forbidden"). */
async function ownRow(viewerId: string, id: string): Promise<Row | CarWashError> {
  const client = createSupabaseAdminClient();
  const branchId = await serverBranchOf(client, viewerId);
  if (branchId === null) return "not_found";
  const { data, error } = await client.from("car_washes").select(COLUMNS).eq("id", id).eq("branch_id", branchId).maybeSingle();
  if (error) throw new CarWashStoreError("read", error.code);
  if (!data) return "not_found";
  const row = data as Row;
  return row.created_by === viewerId ? row : "forbidden";
}

/** Edits a car wash the viewer added. `expectedUpdatedAt` guards against lost updates. */
export async function updateCarWash(viewerId: string, id: string, input: CarWashInput, expectedUpdatedAt: string): Promise<CarWashWrite> {
  const row = await ownRow(viewerId, id);
  if (typeof row === "string") return { ok: false, error: row };
  const { data, error } = await createSupabaseAdminClient().from("car_washes").update(columns(input))
    .eq("id", id).eq("branch_id", row.branch_id).eq("created_by", viewerId).eq("updated_at", expectedUpdatedAt).select("id");
  if (error) return { ok: false, error: storeFailure("update", error.code) };
  return (data ?? []).length === 1 ? { ok: true, value: undefined } : { ok: false, error: "stale" };
}

/** Deactivates or reactivates a car wash the viewer added (car washes are never deleted). */
export async function setCarWashStatus(viewerId: string, id: string, status: CarWashStatus): Promise<CarWashWrite> {
  const row = await ownRow(viewerId, id);
  if (typeof row === "string") return { ok: false, error: row };
  if (row.status === status) return { ok: true, value: undefined };
  const { error } = await createSupabaseAdminClient().from("car_washes").update({ status })
    .eq("id", id).eq("branch_id", row.branch_id).eq("created_by", viewerId);
  if (error) return { ok: false, error: storeFailure("status", error.code) };
  return { ok: true, value: undefined };
}
