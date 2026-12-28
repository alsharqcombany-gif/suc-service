/**
 * Central catalog of audit events.
 *
 * Every event written through the audit logger must use an action listed here.
 * The catalog defines the event vocabulary only; it does not grant or check
 * permissions. Who may perform an action is decided by the domain/server code
 * that calls the logger (see docs/ROLES_AND_PERMISSIONS.md, still TBD).
 *
 * Business event names reflect the product scope in docs/REQUIREMENTS.md and
 * docs/BUSINESS_RULES.md. Detailed workflows (statuses, transitions, driver
 * and worker duties) are unresolved, so these names are provisional and should
 * be adjusted when those workflows are confirmed.
 */

export const AUDIT_CATEGORIES = [
  "authentication",
  "security",
  "user_activity",
  "business",
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_SEVERITIES = ["info", "notice", "warning", "critical"] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const AUDIT_ENTITY_TYPES = [
  "user",
  "session",
  "role",
  "permission",
  "system_setting",
  "audit_log",
  "export",
  "file",
  "approval",
  "vehicle",
  "maintenance_card",
  "maintenance_task",
  "workshop",
  "inspection",
  "followup_request",
  "attachment",
  "route",
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

type OutcomeRule = "success" | "failure" | "either";
type EntityRule = "required" | "optional" | "none";

export interface AuditActionDefinition {
  category: AuditCategory;
  severity: AuditSeverity;
  outcome: OutcomeRule;
  entity: EntityRule;
  /** When set, the entity type must be one of these. */
  entityTypes?: readonly AuditEntityType[];
  /**
   * Fail closed: if the audit record cannot be written, the logger rethrows so
   * the caller's operation (ideally the same transaction) does not complete.
   */
  failClosed: boolean;
}

const def = (d: AuditActionDefinition) => d;

export const AUDIT_ACTIONS = {
  // 1. Authentication
  "auth.login.succeeded": def({ category: "authentication", severity: "info", outcome: "success", entity: "optional", entityTypes: ["session"], failClosed: true }),
  "auth.login.failed": def({ category: "authentication", severity: "warning", outcome: "failure", entity: "none", failClosed: false }),
  "auth.logout": def({ category: "authentication", severity: "info", outcome: "success", entity: "optional", entityTypes: ["session"], failClosed: false }),
  "auth.session.created": def({ category: "authentication", severity: "info", outcome: "success", entity: "required", entityTypes: ["session"], failClosed: true }),
  "auth.session.expired": def({ category: "authentication", severity: "info", outcome: "success", entity: "required", entityTypes: ["session"], failClosed: false }),
  "auth.session.revoked": def({ category: "authentication", severity: "notice", outcome: "success", entity: "required", entityTypes: ["session"], failClosed: true }),
  "auth.password.changed": def({ category: "authentication", severity: "notice", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.password.reset_requested": def({ category: "authentication", severity: "notice", outcome: "either", entity: "optional", entityTypes: ["user"], failClosed: false }),
  // Recovery with a one-time code from an Admin or the Developer (2026-12-24); the code itself is never recorded.
  "auth.password.recovery_code_created": def({ category: "authentication", severity: "warning", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.password.recovery_code_failed": def({ category: "authentication", severity: "warning", outcome: "failure", entity: "optional", entityTypes: ["user"], failClosed: false }),
  "auth.password.recovery_code_accepted": def({ category: "authentication", severity: "warning", outcome: "success", entity: "required", entityTypes: ["user"], failClosed: true }),
  /** The answer to the number a person read out: the way until 2026-12-27, kept for its records. */
  "auth.password.recovery_confirmed": def({ category: "authentication", severity: "warning", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  /** An Admin or the Developer refused a request for a code. */
  "auth.password.recovery_refused": def({ category: "authentication", severity: "warning", outcome: "success", entity: "required", entityTypes: ["user"], failClosed: false }),
  "auth.password.reset_completed": def({ category: "authentication", severity: "warning", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.account.activated": def({ category: "authentication", severity: "notice", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.account.deactivated": def({ category: "authentication", severity: "warning", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.account.locked": def({ category: "authentication", severity: "warning", outcome: "success", entity: "required", entityTypes: ["user"], failClosed: true }),
  "auth.account.unlocked": def({ category: "authentication", severity: "notice", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),

  // Security
  "security.access_denied": def({ category: "security", severity: "warning", outcome: "failure", entity: "optional", failClosed: false }),
  /** A protected system-level role (Developer) passed an authorization check; metadata names the permission. */
  "security.privileged_access": def({ category: "security", severity: "notice", outcome: "success", entity: "none", failClosed: false }),
  /** An Admin or the Developer started viewing another account (view only); the entity is the viewed user. */
  "security.view_as_started": def({ category: "security", severity: "warning", outcome: "success", entity: "required", entityTypes: ["user"], failClosed: true }),
  /** The view ended (the viewer chose to return, or signed out). */
  "security.view_as_ended": def({ category: "security", severity: "notice", outcome: "success", entity: "required", entityTypes: ["user"], failClosed: false }),

  // 2. User activity
  "record.created": def({ category: "user_activity", severity: "info", outcome: "either", entity: "required", failClosed: true }),
  "record.updated": def({ category: "user_activity", severity: "info", outcome: "either", entity: "required", failClosed: true }),
  "record.deleted": def({ category: "user_activity", severity: "notice", outcome: "either", entity: "required", failClosed: true }),
  "record.sensitive_viewed": def({ category: "user_activity", severity: "notice", outcome: "either", entity: "required", failClosed: true }),
  "user.role_changed": def({ category: "user_activity", severity: "critical", outcome: "either", entity: "required", entityTypes: ["user"], failClosed: true }),
  "user.permissions_changed": def({ category: "user_activity", severity: "critical", outcome: "either", entity: "required", entityTypes: ["user", "role"], failClosed: true }),
  "data.exported": def({ category: "user_activity", severity: "notice", outcome: "either", entity: "optional", failClosed: true }),
  "file.downloaded": def({ category: "user_activity", severity: "info", outcome: "either", entity: "required", entityTypes: ["file", "attachment", "export"], failClosed: false }),
  "approval.approved": def({ category: "user_activity", severity: "notice", outcome: "either", entity: "required", failClosed: true }),
  "approval.rejected": def({ category: "user_activity", severity: "notice", outcome: "either", entity: "required", failClosed: true }),
  "settings.changed": def({ category: "user_activity", severity: "critical", outcome: "either", entity: "required", entityTypes: ["system_setting"], failClosed: true }),
  /** The Developer ran a daily job at once; metadata names it. */
  "system.job_started": def({ category: "user_activity", severity: "notice", outcome: "success", entity: "none", failClosed: true }),
  /** An Admin sent a notification to chosen roles or to everyone; metadata names the title, the audience and how many people. */
  "notification.announcement_sent": def({ category: "user_activity", severity: "notice", outcome: "success", entity: "none", failClosed: false }),
  "audit.logs_viewed": def({ category: "security", severity: "info", outcome: "success", entity: "optional", entityTypes: ["audit_log"], failClosed: false }),
  "audit.logs_exported": def({ category: "security", severity: "notice", outcome: "success", entity: "none", failClosed: true }),

  // 3. SUC business activity
  "maintenance_card.created": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.updated": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.status_changed": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.priority_changed": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.cost_changed": def({ category: "business", severity: "warning", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.workshop_selected": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "maintenance_card.workshop_changed": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["maintenance_card"], failClosed: true }),
  "vehicle.assigned": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["vehicle"], failClosed: true }),
  "vehicle.reassigned": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["vehicle"], failClosed: true }),
  "vehicle.supervisor_assigned": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["vehicle"], failClosed: true }),
  "vehicle.supervisor_reassigned": def({ category: "business", severity: "warning", outcome: "either", entity: "required", entityTypes: ["vehicle"], failClosed: true }),
  "vehicle.issue_reported": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["vehicle", "maintenance_card"], failClosed: true }),
  "maintenance_task.assigned": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["maintenance_task"], failClosed: true }),
  "maintenance_task.started": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["maintenance_task"], failClosed: true }),
  "maintenance_task.completed": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["maintenance_task"], failClosed: true }),
  "inspection.recorded": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["inspection", "maintenance_card"], failClosed: true }),
  "followup.request_created": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["followup_request"], failClosed: true }),
  "followup.response_recorded": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["followup_request"], failClosed: true }),
  "attachment.uploaded": def({ category: "business", severity: "info", outcome: "either", entity: "required", entityTypes: ["attachment"], failClosed: true }),
  "attachment.deleted": def({ category: "business", severity: "notice", outcome: "either", entity: "required", entityTypes: ["attachment"], failClosed: true }),
} as const satisfies Record<string, AuditActionDefinition>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(AUDIT_ACTIONS, value);
}

export function getActionDefinition(action: AuditAction): AuditActionDefinition {
  return AUDIT_ACTIONS[action];
}

/** Coded failure reasons; free text goes in the bounded, redacted failureDetail. */
export const AUDIT_FAILURE_REASONS = [
  "invalid_credentials",
  "unknown_account",
  "account_locked",
  "account_inactive",
  "session_expired",
  "forbidden",
  "not_found",
  "validation_failed",
  "conflict",
  "rate_limited",
  "internal_error",
  "other",
] as const;
export type AuditFailureReason = (typeof AUDIT_FAILURE_REASONS)[number];

export const LOGIN_HISTORY_ACTIONS: readonly AuditAction[] = [
  "auth.login.succeeded",
  "auth.login.failed",
  "auth.logout",
  "auth.session.expired",
];
