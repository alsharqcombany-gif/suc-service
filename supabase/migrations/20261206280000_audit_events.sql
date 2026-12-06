BEGIN;

-- Append-only security and activity history. Payload fields are intentionally
-- bounded and mirror src/features/audit/types.ts.
CREATE TABLE IF NOT EXISTS public.audit_events (
  id                     uuid        PRIMARY KEY,
  occurred_at            timestamptz NOT NULL,
  recorded_at             timestamptz NOT NULL DEFAULT now(),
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

CREATE INDEX IF NOT EXISTS audit_events_time_idx ON public.audit_events (occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS audit_events_actor_idx ON public.audit_events (actor_user_id, occurred_at DESC) WHERE actor_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_events_role_idx ON public.audit_events (actor_role, occurred_at DESC) WHERE actor_role IS NOT NULL;
CREATE INDEX IF NOT EXISTS audit_events_action_idx ON public.audit_events (action, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_category_idx ON public.audit_events (category, occurred_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_failure_idx ON public.audit_events (occurred_at DESC) WHERE outcome = 'failure';

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.audit_events TO service_role;

CREATE OR REPLACE FUNCTION public.audit_events_reject_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_catalog.current_setting('app.audit_retention_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
REVOKE ALL ON FUNCTION public.audit_events_reject_change() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS audit_events_no_update_delete ON public.audit_events;
CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION public.audit_events_reject_change();

DROP TRIGGER IF EXISTS audit_events_no_truncate ON public.audit_events;
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON public.audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.audit_events_reject_change();

-- The only deletion path is a scheduled, bounded 90-day retention purge.
CREATE OR REPLACE FUNCTION public.purge_expired_audit_events()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  removed bigint;
BEGIN
  PERFORM pg_catalog.set_config('app.audit_retention_purge', 'on', true);
  DELETE FROM public.audit_events WHERE occurred_at < now() - interval '90 days';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;
REVOKE ALL ON FUNCTION public.purge_expired_audit_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_audit_events() TO service_role;

-- Supabase Cron (pg_cron) is hosted in the current Supabase project.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'suc-audit-retention';
SELECT cron.schedule('suc-audit-retention', '0 3 * * *', 'SELECT public.purge_expired_audit_events();');

COMMIT;

-- No rollback is supplied: audit records and their derived security history
-- must not be silently removed by a routine application rollback.
