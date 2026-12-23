-- A read-only database account for backups (2026-12-23). NOT for the app.
--
-- Until now the export read the tables with the app's secret key, which can also change and delete everything, and
-- which cannot read four tables that keep history (message_revisions, work_report_evaluation_history,
-- evaluation_ranking_changes, appeal_settings). Giving the app's key those tables would let the app read the original
-- text of deleted messages, which it never needs. This account can do one thing: read what a restore needs.
--   * public: every table and sequence, also tables made later (a new table can no longer break or escape the backup).
--     Not registration_rate_limits (throttle counters) nor registration_handoffs (one-time sign-in tokens): both expire
--     and are useless in a restore. Not registration_requests.password_hash / device_token_hash.
--   * auth.users and auth.identities: only the columns that restore an account. Never password hashes, sessions,
--     refresh tokens or one-time tokens: people set a new password after a restore into a new project.
--   * No writes anywhere, nothing in storage, vault or cron. BYPASSRLS is needed because every table forces row security.
-- It has no password here, so nobody can sign in with it until one is set by hand (docs/operations/BACKUP-AND-RECOVERY.md).
-- Additive: no data, table or existing permission changes. Safe to re-run.
-- Rollback: GRANT backup_reader TO postgres; DROP OWNED BY backup_reader; DROP ROLE backup_reader;

BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_reader') THEN
    CREATE ROLE backup_reader LOGIN BYPASSRLS NOCREATEDB NOCREATEROLE CONNECTION LIMIT 3;
  END IF;
END $$;
ALTER ROLE backup_reader SET default_transaction_read_only = on;

GRANT USAGE ON SCHEMA public, auth TO backup_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO backup_reader;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO backup_reader;
REVOKE ALL ON public.registration_rate_limits, public.registration_handoffs, public.registration_requests FROM backup_reader;
DO $$ BEGIN
  EXECUTE (SELECT format('GRANT SELECT (%s) ON public.registration_requests TO backup_reader', string_agg(quote_ident(attname), ', '))
           FROM pg_attribute WHERE attrelid = 'public.registration_requests'::regclass AND attnum > 0 AND NOT attisdropped
             AND attname NOT IN ('password_hash', 'device_token_hash'));
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO backup_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO backup_reader;

GRANT SELECT (id, instance_id, aud, role, email, email_confirmed_at, phone, phone_confirmed_at, raw_app_meta_data, raw_user_meta_data,
              created_at, updated_at, last_sign_in_at, banned_until, deleted_at, is_sso_user, is_anonymous)
  ON auth.users TO backup_reader;
GRANT SELECT (id, provider_id, user_id, identity_data, provider, created_at, updated_at) ON auth.identities TO backup_reader;

-- A GRANT the caller may not give is only a warning, so check the result: anything missing or extra undoes it all.
DO $$
DECLARE v_problem text;
BEGIN
  SELECT string_agg(c.relname || '.' || a.attname, ', ') INTO v_problem FROM pg_class c
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND has_column_privilege('backup_reader', c.oid, a.attnum, 'SELECT') = (c.relname IN ('registration_rate_limits', 'registration_handoffs')
      OR (c.relname = 'registration_requests' AND a.attname IN ('password_hash', 'device_token_hash')));
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'backup_reader: wrong read access on %', v_problem; END IF;

  SELECT string_agg(c.oid::regclass::text, ', ') INTO v_problem FROM pg_class c
  WHERE c.relnamespace IN ('public'::regnamespace, 'auth'::regnamespace) AND c.relkind IN ('r', 'p')
    AND has_table_privilege('backup_reader', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE');
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION 'backup_reader: may write to %', v_problem; END IF;

  IF NOT has_column_privilege('backup_reader', 'auth.users', 'raw_app_meta_data', 'SELECT')
     OR NOT has_column_privilege('backup_reader', 'auth.identities', 'identity_data', 'SELECT') THEN
    RAISE EXCEPTION 'backup_reader: cannot read the accounts';
  END IF;
  IF has_column_privilege('backup_reader', 'auth.users', 'encrypted_password', 'SELECT')
     OR has_any_column_privilege('backup_reader', 'auth.refresh_tokens', 'SELECT')
     OR has_any_column_privilege('backup_reader', 'auth.sessions', 'SELECT') THEN
    RAISE EXCEPTION 'backup_reader: can read passwords or sessions';
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261223240000', 'backup_reader') ON CONFLICT DO NOTHING;

COMMIT;
