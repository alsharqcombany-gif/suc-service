import type { AuditQuery } from "./validation";
import type { AuditRecord } from "./types";

export interface AuditPage {
  items: AuditRecord[];
  total: number;
  page: number;
  pageSize: number;
}

export type AuditAppendResult = { status: "inserted"; record: AuditRecord } | { status: "duplicate"; record: AuditRecord };

/**
 * Append-only persistence contract. There is deliberately no update or delete
 * method: adapters must only insert and read.
 *
 * `Tx` lets a database adapter write the audit record inside the caller's
 * transaction so the business change and its audit record commit or roll back
 * together.
 */
export interface AuditStore<Tx = unknown> {
  /** Inserts a record. A repeated idempotencyKey returns the original record. */
  append(record: AuditRecord, tx?: Tx): Promise<AuditAppendResult>;
  getById(id: string): Promise<AuditRecord | null>;
  /** Newest first (occurredAt DESC, id DESC). */
  query(query: AuditQuery): Promise<AuditPage>;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

const clone = <T>(value: T): T => structuredClone(value);

export function matchesQuery(record: AuditRecord, q: AuditQuery): boolean {
  if (q.actorUserId && record.actorUserId !== q.actorUserId) return false;
  if (q.actorRole && record.actorRole !== q.actorRole) return false;
  if (q.actions?.length && !q.actions.includes(record.action)) return false;
  if (q.categories?.length && !q.categories.includes(record.category)) return false;
  if (q.severities?.length && !q.severities.includes(record.severity)) return false;
  if (q.outcome && record.outcome !== q.outcome) return false;
  if (q.entityType && record.entityType !== q.entityType) return false;
  if (q.entityId && record.entityId !== q.entityId) return false;
  if (q.ipAddress && record.ipAddress !== q.ipAddress) return false;
  if (q.from && record.occurredAt < q.from) return false;
  if (q.to && record.occurredAt >= q.to) return false;
  return true;
}

/**
 * In-process store for development and tests. Records are frozen copies and
 * callers only ever receive clones, so nothing outside can mutate history.
 * Not durable: use a database adapter in any deployed environment.
 */
export class InMemoryAuditStore implements AuditStore {
  readonly #records: AuditRecord[] = [];
  readonly #byId = new Map<string, AuditRecord>();
  readonly #byIdempotencyKey = new Map<string, AuditRecord>();

  async append(record: AuditRecord): Promise<AuditAppendResult> {
    if (record.idempotencyKey) {
      const existing = this.#byIdempotencyKey.get(record.idempotencyKey);
      if (existing) return { status: "duplicate", record: clone(existing) };
    }
    if (this.#byId.has(record.id)) throw new Error("Audit record id already exists");
    const stored = deepFreeze(clone(record));
    this.#records.push(stored);
    this.#byId.set(stored.id, stored);
    if (stored.idempotencyKey) this.#byIdempotencyKey.set(stored.idempotencyKey, stored);
    return { status: "inserted", record: clone(stored) };
  }

  async getById(id: string): Promise<AuditRecord | null> {
    const record = this.#byId.get(id);
    return record ? clone(record) : null;
  }

  async query(query: AuditQuery): Promise<AuditPage> {
    const matches = this.#records
      .filter((record) => matchesQuery(record, query))
      .sort((a, b) => (a.occurredAt === b.occurredAt ? (a.id < b.id ? 1 : -1) : a.occurredAt < b.occurredAt ? 1 : -1));
    const start = (query.page - 1) * query.pageSize;
    return {
      items: matches.slice(start, start + query.pageSize).map(clone),
      total: matches.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
