-- PROPOSED migration — not applied anywhere.
-- The database engine is not approved yet (docs/DATABASE-DESIGN.md). This file
-- describes the audit_events table for PostgreSQL 13+ so a future AuditStore
-- adapter has a ready, reviewed schema. Not executed or verified against a
-- real server. Move it into the real migration tool once a database is chosen.
--
-- Mirrors AuditRecord in src/features/audit/types.ts.

BEGIN;

CREATE TABLE audit_events (
  id                     uuid        PRIMARY KEY,
  occurred_at            timestamptz NOT NULL,
  recorded_at            timestamptz NOT NULL DEFAULT now(),
  category               text        NOT NULL CHECK (category IN ('authentication', 'security', 'user_activity', 'business')),
  action                 text        NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  severity               text        NOT NULL CHECK (severity IN ('info', 'notice', 'warning', 'critical')),
  actor_type             text        NOT NULL CHECK (actor_type IN ('user', 'anonymous', 'system')),
  actor_user_id          text,
  actor_role             text        CHECK (actor_role IN ('Admin', 'Follow-up Department', 'Maintenance Supervisor', 'Worker', 'Driver', 'Developer')),
  actor_component        text,
  identifier_fingerprint char(64),
  entity_type            text,
  entity_id              text,
  outcome                text        NOT NULL CHECK (outcome IN ('success', 'failure')),
  failure_reason         text,
  failure_detail         text        CHECK (char_length(failure_detail) <= 201),
  ip_address             inet,
  user_agent             text        CHECK (char_length(user_agent) <= 512),
  device                 jsonb,
  request_id             text,
  changes                jsonb,
  metadata               jsonb       CHECK (metadata IS NULL OR pg_column_size(metadata) <= 16384),
  idempotency_key        text        UNIQUE,
  integrity_algorithm    text        NOT NULL CHECK (integrity_algorithm IN ('sha256', 'hmac-sha256')),
  integrity_hash         char(64)    NOT NULL,

  CONSTRAINT audit_user_actor CHECK (actor_type <> 'user' OR (actor_user_id IS NOT NULL AND actor_role IS NOT NULL)),
  CONSTRAINT audit_system_actor CHECK (actor_type <> 'system' OR actor_component IS NOT NULL),
  CONSTRAINT audit_failure_reason CHECK ((outcome = 'failure') = (failure_reason IS NOT NULL)),
  CONSTRAINT audit_entity_pair CHECK ((entity_type IS NULL) = (entity_id IS NULL))
);

-- Indexes for the Admin dashboard query patterns (newest first).
CREATE INDEX audit_events_time_idx      ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_actor_idx     ON audit_events (actor_user_id, occurred_at DESC) WHERE actor_user_id IS NOT NULL;
CREATE INDEX audit_events_role_idx      ON audit_events (actor_role, occurred_at DESC) WHERE actor_role IS NOT NULL;
CREATE INDEX audit_events_action_idx    ON audit_events (action, occurred_at DESC);
CREATE INDEX audit_events_category_idx  ON audit_events (category, occurred_at DESC);
CREATE INDEX audit_events_entity_idx    ON audit_events (entity_type, entity_id, occurred_at DESC) WHERE entity_id IS NOT NULL;
CREATE INDEX audit_events_failure_idx   ON audit_events (occurred_at DESC) WHERE outcome = 'failure';
CREATE INDEX audit_events_severity_idx  ON audit_events (occurred_at DESC) WHERE severity IN ('warning', 'critical');
CREATE INDEX audit_events_ip_idx        ON audit_events (ip_address, occurred_at DESC) WHERE ip_address IS NOT NULL;
CREATE INDEX audit_events_fingerprint_idx ON audit_events (identifier_fingerprint, occurred_at DESC) WHERE identifier_fingerprint IS NOT NULL;

-- Append-only enforcement: reject UPDATE, DELETE, and TRUNCATE for every role
-- that does not own the table (and for the owner unless it disables the trigger).
CREATE FUNCTION audit_events_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_reject_change();

CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_reject_change();

REVOKE ALL ON audit_events FROM PUBLIC;

-- Privileges: the application's runtime role should only INSERT and SELECT.
-- The table should be owned by a separate migration role that the app never
-- uses. Replace suc_app with the real role name, then uncomment:
-- GRANT INSERT, SELECT ON audit_events TO suc_app;

COMMIT;

-- Retention: not defined (docs/OPEN_QUESTIONS.md). Any future purge must run
-- as the owner role through a reviewed, audited procedure, never from the app.
