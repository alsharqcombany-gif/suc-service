# Audit logging

A central, server-side audit logging service with an append-only Supabase/Postgres adapter.

**Status:** the core and Supabase adapter are implemented. Login successes/failures, logout, registration decisions, audit reads, and Developer privileged access are wired. The Developer console reads the live records; more business actions remain to be connected. Apply migration `supabase/migrations/20261206280000_audit_events.sql` before deploying the code: production login fails closed if it cannot persist the successful login event. The migration schedules a daily purge for records older than 90 days.

## Architecture

```text
caller (route handler / server action / domain service, server only)
  └─ getAuditLogger().record(event, { tx })        server.ts  (import "server-only")
       ├─ validateAuditEvent      validation.ts  catalog, roles, entity, outcome rules
       ├─ build record            logger.ts      server UTC clock, UUID, IP/UA from request
       │    ├─ computeChanges     diff.ts        changed fields only, sensitive values redacted
       │    ├─ redactMetadata     redaction.ts   secrets, tokens, emails, phone/ID numbers
       │    └─ parseUserAgent     request-context.ts
       ├─ sealRecord              integrity.ts   SHA-256 / HMAC-SHA-256 content hash
       └─ store.append(record,tx) store.ts       append-only interface, idempotency
Developer console                 getAuditReader()       reader.ts      Admin and Developer server-side readers; every read audited
                                                  export.ts      CSV with formula-injection guard
```

| File | Purpose |
|---|---|
| `catalog.ts` | Every allowed action: category, severity, outcome rule, entity rule, fail-closed flag |
| `types.ts` | `AuditActor`, `AuditEventInput`, the stored `AuditRecord` |
| `validation.ts` | Event and dashboard-query validation (`AuditValidationError`) |
| `redaction.ts` / `diff.ts` | Removing sensitive data; before/after diffs |
| `request-context.ts` | IP (trusted-proxy aware), user agent, request id, device parsing |
| `integrity.ts` | Record sealing and `verifyRecordIntegrity` |
| `store.ts` | `AuditStore` contract plus `InMemoryAuditStore` (development/tests only) |
| `supabase-store.ts` | Append-only Supabase/Postgres adapter (service-role, server-only) |
| `logger.ts` | `createAuditLogger`: validates, builds, seals, appends, reports failures |
| `reader.ts` | `createAuditReader`: search, login history, failed logins, security events, suspicious activity, CSV export |
| `server.ts` | The only entry point for app code; configures the store and keys |

## Logged information

Each record contains: `id` (UUID), `occurredAt` (server UTC), `category`, `action`, `severity`, actor (`actorType`, `actorUserId`, `actorRole`, `actorComponent`, `identifierFingerprint`), `entityType`/`entityId`, `outcome`, `failureReason` (a code) and `failureDetail` (redacted, ≤200 chars), `ipAddress`, `userAgent`, `device` (browser/OS/type), `requestId`, `changes` (`[{field, before, after}]`), `metadata`, `idempotencyKey`, `integrityAlgorithm`, and `integrityHash`.

## Event catalog

| Area | Actions |
|---|---|
| Authentication | `auth.login.succeeded`, `auth.login.failed`, `auth.logout`, `auth.session.created`, `auth.session.expired`, `auth.session.revoked`, `auth.password.changed`, `auth.password.reset_requested`, `auth.password.reset_completed`, `auth.password.recovery_code_created`, `auth.password.recovery_code_failed`, `auth.password.recovery_code_accepted`, `auth.password.recovery_confirmed`, `auth.password.recovery_refused`, `auth.account.activated`, `auth.account.deactivated`, `auth.account.locked`, `auth.account.unlocked` |
| Security | `security.access_denied`, `security.privileged_access`, `security.view_as_started`, `security.view_as_ended`, `audit.logs_viewed`, `audit.logs_exported` |
| User activity | `record.created`, `record.updated`, `record.deleted`, `record.sensitive_viewed`, `user.role_changed`, `user.permissions_changed`, `data.exported`, `file.downloaded`, `approval.approved`, `approval.rejected`, `settings.changed` |
| SUC business | `maintenance_card.created`, `.updated`, `.status_changed`, `.priority_changed`, `.cost_changed`, `.workshop_selected`, `.workshop_changed`; `vehicle.assigned`, `vehicle.reassigned`, `vehicle.supervisor_assigned`, `vehicle.supervisor_reassigned`, `vehicle.issue_reported`; `maintenance_task.assigned`, `.started`, `.completed`; `inspection.recorded`; `followup.request_created`, `followup.response_recorded`; `attachment.uploaded`, `attachment.deleted` |

Business action names are **provisional**. Card statuses, transitions, and Driver/Worker duties are unresolved (`docs/OPEN_QUESTIONS.md`); rename or extend the catalog when they are confirmed. The catalog does not decide who may do what.

**Roles:** user actors must have one of the roles in `src/lib/roles.ts` (the five business roles or the protected Developer role). Anonymous actors are used for failed logins and reset requests; system actors are used for session expiry and automatic lockouts.

## Usage

```ts
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { headers } from "next/headers";

// actor comes from the server-side session, never from the request body
await getAuditLogger().record(
  {
    action: "maintenance_card.status_changed",
    actor: { type: "user", userId: session.userId, role: session.role },
    outcome: "success",
    entity: { type: "maintenance_card", id: card.id },
    changes: { before: { status: previous.status }, after: { status: card.status } },
    request: getAuditRequestContext(await headers()),
    idempotencyKey: `card:${card.id}:status:${card.version}`,
  },
  { tx }, // same DB transaction as the change
);
```

Record failures too: `outcome: "failure"` plus a `failureReason` code, e.g. `forbidden` or `validation_failed`.

## Security and integrity

- **Append-only:** `AuditStore` has no update or delete. The in-memory store keeps frozen records and returns copies. Migration `20261206280000_audit_events.sql` denies direct table writes except INSERT, blocks UPDATE/DELETE/TRUNCATE, and grants the server-only `service_role` SELECT/INSERT. A narrowly scoped scheduled purge removes rows older than 90 days.
- **Tamper evidence:** each record is sealed with an HMAC-SHA-256 hash when `AUDIT_INTEGRITY_KEY` is set (otherwise plain SHA-256). Keep the key outside the database.
- **Access:** `canReadAuditLogs` allows only the Admin and Developer roles. Denied attempts are logged as `security.access_denied`; views and exports are themselves logged.
- **Sensitive data:** keys that look like passwords, tokens, secrets, sessions, cookies, OTP/PIN, card/IBAN, national ID, or passport numbers are replaced with `[REDACTED]`. Strings are scanned for JWTs, bearer credentials, `token=` style parameters, email addresses, and numbers of 9 or more digits. Attempted login identifiers are stored only as an HMAC fingerprint (`AUDIT_FINGERPRINT_KEY`), or dropped if no key is set.
- **Validation:** done on the server. Actions, roles, entity types, outcome rules, id formats, and query filters are checked; invalid IPs are dropped; user agents and free text are bounded.
- **Failures are never silent:** every failure goes to `onFailure` (by default a structured `console.error` line without the event payload) and is counted in `logger.health()`. Fail-closed actions (`failClosed` in the catalog, and all validation errors) rethrow `AuditWriteError`, so the surrounding operation or transaction aborts.
- **Duplicates:** repeating an `idempotencyKey` returns the original record (`status: "duplicate"`).

## Integration points still to connect

| When this is built | Log |
|---|---|
| Login/logout/session handling | `auth.login.*`, `auth.logout`, `auth.session.*` |
| Password change/reset, account admin | `auth.password.*`, `auth.account.*` |
| Authorization guard (server) | `security.access_denied` on every denial |
| User/role administration | `user.role_changed`, `user.permissions_changed`, `record.*` |
| Settings, exports, downloads, approvals | `settings.changed`, `data.exported`, `file.downloaded`, `approval.*` |
| Registration requests (connected) | `approval.approved` / `approval.rejected` (entity `approval` = request id; no applicant personal data) and `auth.account.activated` — `src/features/registration/service.ts` |
| Vehicles, cards, tasks, inspections, follow-up, uploads | catalog business events, using `{ tx }` |
| Admin Audit Logs page | `getAuditReader()` methods, using the Admin session as the viewer |
| Supabase/Postgres configured | `SupabaseAuditStore` is selected automatically when the server-only Supabase keys are present |

## Tests

`npm test` compiles this module with `tsconfig.test.json` and runs `audit.test.ts` with Node's built-in test runner. It covers authentication events, all roles, business events, every catalog action, validation, redaction, diffs, idempotency, immutability, tamper detection, store failures, transaction pass-through, Admin and Developer-only access, suspicious-activity detection, and safe CSV export.

## Known limitations

- Sign-in, logout, account approval, audit-read, and Developer authorization events are recorded. Branch, communication, support, and tracking actions are not all wired into this audit trail yet.
- The audit UI is currently Developer-only; `canReadAuditLogs` also permits Admin for a future Admin page.
- Records are hashed individually, not hash-chained, so a deleted row is caught by the database triggers and privileges, not by the hashes.
- `trustedProxyCount` defaults to 1. Set it to match the real deployment.
- Retention is 90 days. Suspicious-activity thresholds and further business-event coverage remain open.
- Pattern-based redaction is a safety net. Callers should still avoid passing personal data in `metadata`.
