import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { AuditQuery } from "./validation";
import type { AuditAppendResult, AuditPage, AuditStore } from "./store";
import type { AuditRecord } from "./types";

type SupabaseClient = ReturnType<typeof createSupabaseAdminClient>;
type AuditRow = Record<string, unknown>;

const COLUMNS = [
  "id", "occurred_at", "category", "action", "severity", "actor_type", "actor_user_id", "actor_role",
  "actor_component", "identifier_fingerprint", "entity_type", "entity_id", "outcome", "failure_reason",
  "failure_detail", "ip_address", "user_agent", "device", "request_id", "changes", "metadata",
  "idempotency_key", "integrity_algorithm", "integrity_hash",
].join(",");

function recordToRow(record: AuditRecord): AuditRow {
  return {
    id: record.id,
    occurred_at: record.occurredAt,
    category: record.category,
    action: record.action,
    severity: record.severity,
    actor_type: record.actorType,
    actor_user_id: record.actorUserId,
    actor_role: record.actorRole,
    actor_component: record.actorComponent,
    identifier_fingerprint: record.identifierFingerprint,
    entity_type: record.entityType,
    entity_id: record.entityId,
    outcome: record.outcome,
    failure_reason: record.failureReason,
    failure_detail: record.failureDetail,
    ip_address: record.ipAddress,
    user_agent: record.userAgent,
    device: record.device,
    request_id: record.requestId,
    changes: record.changes,
    metadata: record.metadata,
    idempotency_key: record.idempotencyKey,
    integrity_algorithm: record.integrityAlgorithm,
    integrity_hash: record.integrityHash,
  };
}

function rowToRecord(row: AuditRow): AuditRecord {
  return {
    id: row.id as string,
    occurredAt: row.occurred_at as string,
    category: row.category as AuditRecord["category"],
    action: row.action as AuditRecord["action"],
    severity: row.severity as AuditRecord["severity"],
    actorType: row.actor_type as AuditRecord["actorType"],
    actorUserId: row.actor_user_id as string | null,
    actorRole: row.actor_role as AuditRecord["actorRole"],
    actorComponent: row.actor_component as string | null,
    identifierFingerprint: row.identifier_fingerprint as string | null,
    entityType: row.entity_type as AuditRecord["entityType"],
    entityId: row.entity_id as string | null,
    outcome: row.outcome as AuditRecord["outcome"],
    failureReason: row.failure_reason as AuditRecord["failureReason"],
    failureDetail: row.failure_detail as string | null,
    ipAddress: row.ip_address as string | null,
    userAgent: row.user_agent as string | null,
    device: row.device as AuditRecord["device"],
    requestId: row.request_id as string | null,
    changes: row.changes as AuditRecord["changes"],
    metadata: row.metadata as Record<string, unknown> | null,
    idempotencyKey: row.idempotency_key as string | null,
    integrityAlgorithm: row.integrity_algorithm as AuditRecord["integrityAlgorithm"],
    integrityHash: row.integrity_hash as string,
  };
}

function throwDatabaseError(error: { code?: string; message?: string }): never {
  const result = new Error("Audit database operation failed");
  Object.assign(result, { code: error.code });
  throw result;
}

/** Supabase/Postgres adapter for the append-only audit store. Server-only. */
export class SupabaseAuditStore implements AuditStore {
  constructor(private readonly client: SupabaseClient) {}

  async append(record: AuditRecord): Promise<AuditAppendResult> {
    const { data, error } = await this.client.from("audit_events").insert(recordToRow(record)).select(COLUMNS).single();
    if (!error && data) return { status: "inserted", record: rowToRecord(data as unknown as AuditRow) };
    if (error?.code === "23505" && record.idempotencyKey) {
      const duplicate = await this.client.from("audit_events").select(COLUMNS).eq("idempotency_key", record.idempotencyKey).maybeSingle();
      if (!duplicate.error && duplicate.data) return { status: "duplicate", record: rowToRecord(duplicate.data as unknown as AuditRow) };
    }
    throwDatabaseError(error ?? { message: "Audit insert returned no record" });
  }

  async getById(id: string): Promise<AuditRecord | null> {
    const { data, error } = await this.client.from("audit_events").select(COLUMNS).eq("id", id).maybeSingle();
    if (error) throwDatabaseError(error);
    return data ? rowToRecord(data as unknown as AuditRow) : null;
  }

  async query(query: AuditQuery): Promise<AuditPage> {
    let request = this.client.from("audit_events").select(COLUMNS, { count: "exact" });
    if (query.actorUserId) request = request.eq("actor_user_id", query.actorUserId);
    if (query.actorRole) request = request.eq("actor_role", query.actorRole);
    if (query.actions?.length) request = request.in("action", [...query.actions]);
    if (query.categories?.length) request = request.in("category", [...query.categories]);
    if (query.severities?.length) request = request.in("severity", [...query.severities]);
    if (query.outcome) request = request.eq("outcome", query.outcome);
    if (query.entityType) request = request.eq("entity_type", query.entityType);
    if (query.entityId) request = request.eq("entity_id", query.entityId);
    if (query.ipAddress) request = request.eq("ip_address", query.ipAddress);
    if (query.from) request = request.gte("occurred_at", query.from);
    if (query.to) request = request.lt("occurred_at", query.to);
    const start = (query.page - 1) * query.pageSize;
    const { data, error, count } = await request
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + query.pageSize - 1);
    if (error) throwDatabaseError(error);
    return {
      items: (data ?? []).map((row) => rowToRecord(row as unknown as AuditRow)),
      total: count ?? 0,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}

export function createSupabaseAuditStore() {
  return new SupabaseAuditStore(createSupabaseAdminClient());
}
