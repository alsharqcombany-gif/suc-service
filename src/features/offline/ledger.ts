import "server-only";
import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { OpKind } from "./model";

/** The table `offline_operations` (migration 20261227230000): each operation from a device is applied once. */

/** A request that stopped half way (the function was ended) gives its claim up after this long. */
const CLAIM_MS = 2 * 60_000;

export class LedgerError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`offline ledger ${operation} failed (${code ?? "unknown"})`);
    this.name = "LedgerError";
  }
}

export type LedgerEntry = Readonly<{
  id: string; userId: string; kind: OpKind; entityId: string | null; role: string | null; branchId: string | null;
  hash: string; capturedAt: number;
}>;

export type Claim =
  | Readonly<{ state: "new"; replay: boolean; firstAt: string; attempt: number }>
  | Readonly<{ state: "applied"; result: Record<string, unknown>; at: number }>
  /** Another request is applying it at this moment. */
  | Readonly<{ state: "busy" }>
  /** The id belongs to somebody else, or was used for something else. */
  | Readonly<{ state: "refused"; error: "forbidden" | "idReused" }>;

type Row = { user_id: string; payload_hash: string; status: string; attempts: number; received_at: string; claimed_at: string; completed_at: string | null; result: Record<string, unknown> | null };
const COLUMNS = "user_id,payload_hash,status,attempts,received_at,claimed_at,completed_at,result";

export async function claimOperation(entry: LedgerEntry, now = Date.now()): Promise<Claim> {
  const table = () => createSupabaseAdminClient().from("offline_operations");
  const inserted = await table().insert({
    id: entry.id, user_id: entry.userId, kind: entry.kind, entity_id: entry.entityId, role: entry.role, branch_id: entry.branchId,
    payload_hash: entry.hash, captured_at: new Date(entry.capturedAt).toISOString(),
  }).select("received_at").single();
  if (!inserted.error) return { state: "new", replay: false, firstAt: (inserted.data as { received_at: string }).received_at, attempt: 1 };
  if (inserted.error.code !== "23505") throw new LedgerError("insert", inserted.error.code);

  const { data, error } = await table().select(COLUMNS).eq("id", entry.id).maybeSingle();
  if (error || !data) throw new LedgerError("read", error?.code);
  const row = data as unknown as Row;
  if (row.user_id !== entry.userId) return { state: "refused", error: "forbidden" };
  if (row.status === "applied") {
    if (row.payload_hash !== entry.hash) return { state: "refused", error: "idReused" };
    return { state: "applied", result: row.result ?? {}, at: Date.parse(row.completed_at ?? row.received_at) };
  }
  if (row.status === "processing" && now - Date.parse(row.claimed_at) < CLAIM_MS) return { state: "busy" };
  // Take it over; of two requests that try, `attempts` lets one win.
  const taken = await table().update({
    status: "processing", error: null, attempts: row.attempts + 1, claimed_at: new Date(now).toISOString(), payload_hash: entry.hash, entity_id: entry.entityId,
  }).eq("id", entry.id).eq("attempts", row.attempts).neq("status", "applied").select("id");
  if (taken.error) throw new LedgerError("claim", taken.error.code);
  if ((taken.data ?? []).length !== 1) return { state: "busy" };
  return { state: "new", replay: true, firstAt: row.received_at, attempt: row.attempts + 1 };
}

/** Stores the answer. A `retry` gives the claim up at once, so the next attempt does not wait for it to lapse. */
export async function settleOperation(id: string, attempt: number, outcome: Readonly<{ status: "applied" | "rejected" | "conflict" | "retry"; error?: string; result?: Record<string, unknown>; entityId?: string | null }>, now = Date.now()): Promise<void> {
  const patch = outcome.status === "retry"
    ? { status: "processing", claimed_at: new Date(now - CLAIM_MS).toISOString(), error: outcome.error?.slice(0, 60) ?? null }
    : {
      status: outcome.status, error: outcome.error?.slice(0, 60) ?? null, result: outcome.result ?? null,
      completed_at: outcome.status === "applied" ? new Date(now).toISOString() : null,
      ...(outcome.entityId ? { entity_id: outcome.entityId } : {}),
    };
  const { error } = await createSupabaseAdminClient().from("offline_operations").update(patch).eq("id", id).eq("attempts", attempt);
  if (error) throw new LedgerError("settle", error.code);
}

/** The record an operation of this account created, for one that refers to it by the operation's id. */
export async function recordOfOperation(userId: string, opId: string): Promise<string | null> {
  const { data, error } = await createSupabaseAdminClient().from("offline_operations").select("entity_id").eq("id", opId).eq("user_id", userId).eq("status", "applied").maybeSingle();
  if (error) throw new LedgerError("record", error.code);
  return (data as { entity_id: string | null } | null)?.entity_id ?? null;
}

/** The same content always gives the same value: keys in order, and each file by its size and bytes. */
export function payloadHash(kind: string, payload: unknown, files: readonly { field: string; bytes: Uint8Array }[]): string {
  const hash = createHash("sha256").update(kind).update(stable(payload));
  for (const file of files) hash.update(`|${file.field}:${file.bytes.byteLength}:`).update(file.bytes);
  return hash.digest("hex");
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

/** When each of these records was recorded without a connection and when it arrived; none before the migration. */
export async function offlineRecords(entityIds: readonly string[], kinds: readonly OpKind[]): Promise<Map<string, { capturedAt: string; receivedAt: string }>> {
  if (entityIds.length === 0) return new Map();
  const { data, error } = await createSupabaseAdminClient().from("offline_operations").select("entity_id,captured_at,received_at").in("entity_id", [...entityIds]).in("kind", [...kinds]).eq("status", "applied").limit(1000);
  if (error) return new Map();
  return new Map(((data ?? []) as { entity_id: string; captured_at: string; received_at: string }[])
    .filter((row) => Date.parse(row.received_at) - Date.parse(row.captured_at) >= 2 * 60_000)
    .map((row) => [row.entity_id, { capturedAt: row.captured_at, receivedAt: row.received_at }]));
}
