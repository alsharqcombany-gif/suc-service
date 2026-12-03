import { LOGIN_HISTORY_ACTIONS, type AuditAction } from "./catalog";
import { auditRecordsToCsv } from "./export";
import type { AuditLogger } from "./logger";
import type { AuditPage, AuditStore } from "./store";
import type { AuditActor, AuditRecord, AuditRequestContext } from "./types";
import { MAX_PAGE_SIZE, validateAuditQuery, type AuditQuery } from "./validation";

export class AuditAccessDeniedError extends Error {
  constructor() {
    super("Audit logs are restricted to Admin and Developer users");
    this.name = "AuditAccessDeniedError";
  }
}

/** The signed-in viewer, resolved from the server-side session. */
export interface AuditViewer {
  actor: AuditActor;
  request?: AuditRequestContext;
}

/**
 * Access policy. Only Admin and the protected Developer role may read audit
 * logs. Finer-grained permissions are TBD (docs/OPEN_QUESTIONS.md); tighten
 * here when defined.
 */
export function canReadAuditLogs(actor: AuditActor): boolean {
  return actor.type === "user" && (actor.role === "Admin" || actor.role === "Developer");
}

export const MAX_EXPORT_ROWS = 10_000;

export interface SuspiciousIndicator {
  kind: "repeated_failed_logins" | "failed_logins_from_ip" | "repeated_access_denied";
  key: string;
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface SuspiciousThresholds {
  failedLoginsPerAccount: number;
  failedLoginsPerIp: number;
  accessDeniedPerUser: number;
}

export const DEFAULT_SUSPICIOUS_THRESHOLDS: SuspiciousThresholds = {
  failedLoginsPerAccount: 5,
  failedLoginsPerIp: 10,
  accessDeniedPerUser: 3,
};

/** Pure aggregation over failure records within a time window. */
export function detectSuspiciousActivity(
  records: AuditRecord[],
  thresholds: SuspiciousThresholds = DEFAULT_SUSPICIOUS_THRESHOLDS,
): SuspiciousIndicator[] {
  const groups = new Map<string, SuspiciousIndicator>();
  const bump = (kind: SuspiciousIndicator["kind"], key: string | null, at: string) => {
    if (!key) return;
    const id = `${kind}|${key}`;
    const group = groups.get(id) ?? { kind, key, count: 0, firstAt: at, lastAt: at };
    group.count += 1;
    if (at < group.firstAt) group.firstAt = at;
    if (at > group.lastAt) group.lastAt = at;
    groups.set(id, group);
  };
  for (const r of records) {
    if (r.outcome !== "failure") continue;
    if (r.action === "auth.login.failed") {
      bump("repeated_failed_logins", r.actorUserId ?? r.identifierFingerprint, r.occurredAt);
      bump("failed_logins_from_ip", r.ipAddress, r.occurredAt);
    } else if (r.action === "security.access_denied") {
      bump("repeated_access_denied", r.actorUserId ?? r.ipAddress, r.occurredAt);
    }
  }
  const limit: Record<SuspiciousIndicator["kind"], number> = {
    repeated_failed_logins: thresholds.failedLoginsPerAccount,
    failed_logins_from_ip: thresholds.failedLoginsPerIp,
    repeated_access_denied: thresholds.accessDeniedPerUser,
  };
  return Array.from(groups.values())
    .filter((g) => g.count >= limit[g.kind])
    .sort((a, b) => b.count - a.count);
}

export interface AuditReader {
  search(viewer: AuditViewer, rawQuery: unknown): Promise<AuditPage>;
  getEvent(viewer: AuditViewer, id: string): Promise<AuditRecord | null>;
  loginHistory(viewer: AuditViewer, rawQuery: unknown): Promise<AuditPage>;
  failedLogins(viewer: AuditViewer, rawQuery: unknown): Promise<AuditPage>;
  securityEvents(viewer: AuditViewer, rawQuery: unknown): Promise<AuditPage>;
  suspiciousActivity(viewer: AuditViewer, window: { from: string; to?: string }, thresholds?: SuspiciousThresholds): Promise<SuspiciousIndicator[]>;
  exportCsv(viewer: AuditViewer, rawQuery: unknown): Promise<{ csv: string; rowCount: number; truncated: boolean }>;
}

/**
 * Admin and Developer read access. Every read is itself audited; denied attempts are
 * recorded as security events.
 */
export function createAuditReader(deps: { store: AuditStore; logger: AuditLogger }): AuditReader {
  const { store, logger } = deps;

  async function authorize(viewer: AuditViewer, target: string) {
    if (canReadAuditLogs(viewer.actor)) return;
    await logger.record({
      action: "security.access_denied",
      actor: viewer.actor,
      outcome: "failure",
      failureReason: "forbidden",
      entity: { type: "audit_log", id: "audit_events" },
      metadata: { target },
      request: viewer.request,
    });
    throw new AuditAccessDeniedError();
  }

  function summarize(query: AuditQuery) {
    const { page, pageSize, ...filters } = query;
    return { filters, page, pageSize };
  }

  async function searchWith(viewer: AuditViewer, rawQuery: unknown, view: string, fixed: Partial<AuditQuery> = {}) {
    await authorize(viewer, view);
    const query = { ...validateAuditQuery(rawQuery), ...fixed };
    const page = await store.query(query);
    await logger.record({
      action: "audit.logs_viewed",
      actor: viewer.actor,
      outcome: "success",
      metadata: { view, ...summarize(query), resultCount: page.items.length },
      request: viewer.request,
    });
    return page;
  }

  return {
    search: (viewer, rawQuery) => searchWith(viewer, rawQuery, "search"),
    loginHistory: (viewer, rawQuery) => searchWith(viewer, rawQuery, "login_history", { actions: [...LOGIN_HISTORY_ACTIONS] }),
    failedLogins: (viewer, rawQuery) =>
      searchWith(viewer, rawQuery, "failed_logins", { actions: ["auth.login.failed"], outcome: "failure" }),
    securityEvents: (viewer, rawQuery) =>
      searchWith(viewer, rawQuery, "security_events", { severities: ["warning", "critical"] }),

    async getEvent(viewer, id) {
      await authorize(viewer, "event_detail");
      if (typeof id !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
      const record = await store.getById(id);
      await logger.record({
        action: "audit.logs_viewed",
        actor: viewer.actor,
        outcome: "success",
        entity: { type: "audit_log", id },
        metadata: { view: "event_detail", found: record !== null },
        request: viewer.request,
      });
      return record;
    },

    async suspiciousActivity(viewer, window, thresholds) {
      await authorize(viewer, "suspicious_activity");
      const actions: AuditAction[] = ["auth.login.failed", "security.access_denied"];
      const base = validateAuditQuery({ from: window.from, to: window.to, pageSize: MAX_PAGE_SIZE });
      const records: AuditRecord[] = [];
      for (let page = 1; records.length < MAX_EXPORT_ROWS; page += 1) {
        const result = await store.query({ ...base, actions, outcome: "failure", page });
        records.push(...result.items);
        if (result.items.length < base.pageSize) break;
      }
      await logger.record({
        action: "audit.logs_viewed",
        actor: viewer.actor,
        outcome: "success",
        metadata: { view: "suspicious_activity", from: base.from, to: base.to },
        request: viewer.request,
      });
      return detectSuspiciousActivity(records, thresholds);
    },

    async exportCsv(viewer, rawQuery) {
      await authorize(viewer, "export");
      const base = validateAuditQuery({ ...(rawQuery as object), page: 1, pageSize: MAX_PAGE_SIZE });
      const records: AuditRecord[] = [];
      let total = 0;
      for (let page = 1; records.length < MAX_EXPORT_ROWS; page += 1) {
        const result = await store.query({ ...base, page });
        total = result.total;
        records.push(...result.items);
        if (result.items.length < base.pageSize) break;
      }
      const rows = records.slice(0, MAX_EXPORT_ROWS);
      // Fail closed: an export that cannot be audited is not returned.
      await logger.record(
        {
          action: "audit.logs_exported",
          actor: viewer.actor,
          outcome: "success",
          metadata: { format: "csv", ...summarize(base), rowCount: rows.length, total },
          request: viewer.request,
        },
        { failClosed: true },
      );
      return { csv: auditRecordsToCsv(rows), rowCount: rows.length, truncated: total > rows.length };
    },
  };
}
