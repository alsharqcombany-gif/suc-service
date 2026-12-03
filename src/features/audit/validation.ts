import { SYSTEM_ROLES, type SystemRole } from "../../lib/roles";
import {
  AUDIT_ACTIONS,
  AUDIT_CATEGORIES,
  AUDIT_ENTITY_TYPES,
  AUDIT_FAILURE_REASONS,
  AUDIT_SEVERITIES,
  getActionDefinition,
  isAuditAction,
  type AuditAction,
  type AuditCategory,
  type AuditEntityType,
  type AuditFailureReason,
  type AuditSeverity,
} from "./catalog";
import type { AuditActor, AuditEventInput, AuditOutcome } from "./types";

export class AuditValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid audit event: ${issues.join("; ")}`);
    this.name = "AuditValidationError";
    this.issues = issues;
  }
}

const ID_PATTERN = /^[A-Za-z0-9._:@-]{1,128}$/;
const COMPONENT_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:/-]{1,200}$/;
const MAX_IDENTIFIER = 320;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

export function isSystemRole(value: unknown): value is SystemRole {
  return oneOf(SYSTEM_ROLES, value);
}

function validateActor(value: unknown, issues: string[]): AuditActor | null {
  if (!isRecord(value)) {
    issues.push("actor must be an object");
    return null;
  }
  switch (value.type) {
    case "user":
      if (typeof value.userId !== "string" || !ID_PATTERN.test(value.userId)) issues.push("actor.userId is invalid");
      if (!isSystemRole(value.role)) issues.push("actor.role must be one of the system roles");
      return { type: "user", userId: value.userId as string, role: value.role as SystemRole };
    case "anonymous":
      if (
        value.attemptedIdentifier !== undefined &&
        (typeof value.attemptedIdentifier !== "string" || value.attemptedIdentifier.length > MAX_IDENTIFIER)
      ) {
        issues.push("actor.attemptedIdentifier is invalid");
      }
      return { type: "anonymous", attemptedIdentifier: value.attemptedIdentifier as string | undefined };
    case "system":
      if (typeof value.component !== "string" || !COMPONENT_PATTERN.test(value.component)) {
        issues.push("actor.component is invalid");
      }
      return { type: "system", component: value.component as string };
    default:
      issues.push("actor.type must be user, anonymous, or system");
      return null;
  }
}

/**
 * Validates an event on the server. Throws AuditValidationError listing every
 * problem. Request context is not validated here: invalid IP/user-agent values
 * are dropped later rather than rejecting the event.
 */
export function validateAuditEvent(input: unknown): AuditEventInput {
  const issues: string[] = [];
  if (!isRecord(input)) throw new AuditValidationError(["event must be an object"]);

  if (!isAuditAction(input.action)) {
    throw new AuditValidationError([`unknown action ${JSON.stringify(String(input.action)).slice(0, 80)}`]);
  }
  const action = input.action as AuditAction;
  const definition = getActionDefinition(action);

  const actor = validateActor(input.actor, issues);

  const outcome = input.outcome;
  if (outcome !== "success" && outcome !== "failure") issues.push("outcome must be success or failure");
  else if (definition.outcome !== "either" && definition.outcome !== outcome) {
    issues.push(`${action} requires outcome ${definition.outcome}`);
  }

  if (outcome === "failure") {
    if (!oneOf(AUDIT_FAILURE_REASONS, input.failureReason)) issues.push("failureReason is required for failures and must be a known code");
  } else if (input.failureReason !== undefined || input.failureDetail !== undefined) {
    issues.push("failureReason/failureDetail are only allowed for failures");
  }
  if (input.failureDetail !== undefined && typeof input.failureDetail !== "string") issues.push("failureDetail must be a string");

  let entity: AuditEventInput["entity"];
  if (input.entity !== undefined) {
    if (!isRecord(input.entity)) issues.push("entity must be an object");
    else {
      if (!oneOf(AUDIT_ENTITY_TYPES, input.entity.type)) issues.push("entity.type is unknown");
      else if (definition.entityTypes && !definition.entityTypes.includes(input.entity.type)) {
        issues.push(`entity.type ${input.entity.type} is not allowed for ${action}`);
      }
      if (typeof input.entity.id !== "string" || !ID_PATTERN.test(input.entity.id)) issues.push("entity.id is invalid");
      entity = { type: input.entity.type as AuditEntityType, id: input.entity.id as string };
    }
  }
  if (definition.entity === "required" && !entity) issues.push(`${action} requires an entity`);
  if (definition.entity === "none" && input.entity !== undefined) issues.push(`${action} does not take an entity`);

  if (input.changes !== undefined) {
    if (!isRecord(input.changes)) issues.push("changes must be an object");
    else {
      const { before, after } = input.changes;
      if (before != null && !isRecord(before)) issues.push("changes.before must be an object or null");
      if (after != null && !isRecord(after)) issues.push("changes.after must be an object or null");
    }
  }
  if (input.metadata !== undefined && !isRecord(input.metadata)) issues.push("metadata must be an object");
  if (input.request !== undefined && !isRecord(input.request)) issues.push("request must be an object");
  if (input.idempotencyKey !== undefined && (typeof input.idempotencyKey !== "string" || !IDEMPOTENCY_PATTERN.test(input.idempotencyKey))) {
    issues.push("idempotencyKey is invalid");
  }

  if (issues.length > 0 || !actor) throw new AuditValidationError(issues);

  return {
    action,
    actor,
    outcome: outcome as AuditOutcome,
    failureReason: input.failureReason as AuditFailureReason | undefined,
    failureDetail: input.failureDetail as string | undefined,
    entity,
    changes: input.changes as AuditEventInput["changes"],
    metadata: input.metadata as Record<string, unknown> | undefined,
    request: input.request as AuditEventInput["request"],
    idempotencyKey: input.idempotencyKey as string | undefined,
  };
}

/* ---------- Query validation (Admin dashboard filters) ---------- */

export interface AuditQuery {
  actorUserId?: string;
  actorRole?: SystemRole;
  actions?: AuditAction[];
  categories?: AuditCategory[];
  severities?: AuditSeverity[];
  outcome?: AuditOutcome;
  entityType?: AuditEntityType;
  entityId?: string;
  ipAddress?: string;
  /** Inclusive lower bound, ISO-8601. */
  from?: string;
  /** Exclusive upper bound, ISO-8601. */
  to?: string;
  page: number;
  pageSize: number;
}

export const MAX_PAGE_SIZE = 100;

function parseList<T extends string>(value: unknown, list: readonly T[], name: string, issues: string[]): T[] | undefined {
  if (value === undefined || value === "") return undefined;
  const raw = Array.isArray(value) ? value : String(value).split(",");
  const items = raw.map((item) => String(item).trim()).filter(Boolean);
  const invalid = items.filter((item) => !(list as readonly string[]).includes(item));
  if (invalid.length) issues.push(`${name} contains unknown values`);
  return items as T[];
}

function parseDate(value: unknown, name: string, issues: string[]): string | undefined {
  if (value === undefined || value === "") return undefined;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    issues.push(`${name} must be an ISO date`);
    return undefined;
  }
  return date.toISOString();
}

/** Validates untrusted dashboard filter input (e.g. URL search params). */
export function validateAuditQuery(input: unknown): AuditQuery {
  const raw = isRecord(input) ? input : {};
  const issues: string[] = [];
  const query: AuditQuery = { page: 1, pageSize: 25 };

  const page = raw.page === undefined ? 1 : Number(raw.page);
  if (!Number.isInteger(page) || page < 1 || page > 100_000) issues.push("page is invalid");
  else query.page = page;
  const pageSize = raw.pageSize === undefined ? 25 : Number(raw.pageSize);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) issues.push(`pageSize must be 1-${MAX_PAGE_SIZE}`);
  else query.pageSize = pageSize;

  if (raw.actorUserId !== undefined && raw.actorUserId !== "") {
    if (typeof raw.actorUserId !== "string" || !ID_PATTERN.test(raw.actorUserId)) issues.push("actorUserId is invalid");
    else query.actorUserId = raw.actorUserId;
  }
  if (raw.actorRole !== undefined && raw.actorRole !== "") {
    if (!isSystemRole(raw.actorRole)) issues.push("actorRole is invalid");
    else query.actorRole = raw.actorRole;
  }
  query.actions = parseList(raw.actions, Object.keys(AUDIT_ACTIONS) as AuditAction[], "actions", issues);
  query.categories = parseList(raw.categories, AUDIT_CATEGORIES, "categories", issues);
  query.severities = parseList(raw.severities, AUDIT_SEVERITIES, "severities", issues);
  if (raw.outcome !== undefined && raw.outcome !== "") {
    if (raw.outcome !== "success" && raw.outcome !== "failure") issues.push("outcome is invalid");
    else query.outcome = raw.outcome;
  }
  if (raw.entityType !== undefined && raw.entityType !== "") {
    if (!oneOf(AUDIT_ENTITY_TYPES, raw.entityType)) issues.push("entityType is invalid");
    else query.entityType = raw.entityType;
  }
  if (raw.entityId !== undefined && raw.entityId !== "") {
    if (typeof raw.entityId !== "string" || !ID_PATTERN.test(raw.entityId)) issues.push("entityId is invalid");
    else query.entityId = raw.entityId;
  }
  if (raw.ipAddress !== undefined && raw.ipAddress !== "") {
    if (typeof raw.ipAddress !== "string" || raw.ipAddress.length > 45 || !/^[0-9a-fA-F:.]+$/.test(raw.ipAddress)) issues.push("ipAddress is invalid");
    else query.ipAddress = raw.ipAddress;
  }
  query.from = parseDate(raw.from, "from", issues);
  query.to = parseDate(raw.to, "to", issues);
  if (query.from && query.to && query.from >= query.to) issues.push("from must be before to");

  if (issues.length) throw new AuditValidationError(issues);
  return query;
}
