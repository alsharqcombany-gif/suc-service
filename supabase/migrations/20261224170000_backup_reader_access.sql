-- The backup account can read the accounts and the list of files (2026-12-24). NOT for the app.
--
-- 1. Accounts. Migration 20261223240000 meant to let backup_reader read auth.users and auth.identities, but Supabase
--    does not let the project owner give access to the auth schema: that GRANT was only a warning, and the first backup
--    with this account would have stopped with "permission denied for schema auth". Two functions now return exactly
--    the columns that migration listed: never password hashes, sessions or tokens. Only backup_reader may call them.
-- 2. Files. The daily backup listed the files folder by folder through the Storage API, about 3,500 requests per run,
--    which kept the small live database busy. Bucket, name and metadata (size, type) of storage.objects are now
--    readable, so the list is one query at the same moment in time as the tables. The files themselves are still
--    downloaded with the server key.
-- Additive: no data, table or existing permission changes; nothing can be written. Until backup_reader has a password
-- nobody can use any of it. Safe to re-run. Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.backup_auth_users()
RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT to_jsonb(t) FROM (
    SELECT id, instance_id, aud, role, email, email_confirmed_at, phone, phone_confirmed_at, raw_app_meta_data, raw_user_meta_data,
           created_at, updated_at, last_sign_in_at, banned_until, deleted_at, is_sso_user, is_anonymous
    FROM auth.users) t;
$$;
CREATE OR REPLACE FUNCTION public.backup_auth_identities()
RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT to_jsonb(t) FROM (SELECT id, provider_id, user_id, identity_data, provider, created_at, updated_at FROM auth.identities) t;
$$;
REVOKE ALL ON FUNCTION public.backup_auth_users(), public.backup_auth_identities() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.backup_auth_users(), public.backup_auth_identities() TO backup_reader;

GRANT USAGE ON SCHEMA storage TO backup_reader;
GRANT SELECT (bucket_id, name, metadata) ON storage.objects TO backup_reader;

-- A GRANT the caller may not give is only a warning, so check what the account can really do.
DO $$ BEGIN
  IF NOT (has_schema_privilege('backup_reader', 'public', 'USAGE')
          AND has_function_privilege('backup_reader', 'public.backup_auth_users()', 'EXECUTE')
          AND has_function_privilege('backup_reader', 'public.backup_auth_identities()', 'EXECUTE')
          AND has_schema_privilege('backup_reader', 'storage', 'USAGE')
          AND has_column_privilege('backup_reader', 'storage.objects', 'bucket_id', 'SELECT')
          AND has_column_privilege('backup_reader', 'storage.objects', 'name', 'SELECT')
          AND has_column_privilege('backup_reader', 'storage.objects', 'metadata', 'SELECT')) THEN
    RAISE EXCEPTION 'backup_reader: cannot read the accounts or the list of files';
  END IF;
  IF has_any_column_privilege('backup_reader', 'storage.objects', 'INSERT, UPDATE')
     OR has_table_privilege('backup_reader', 'storage.objects', 'DELETE, TRUNCATE')
     OR has_schema_privilege('backup_reader', 'storage', 'CREATE') THEN
    RAISE EXCEPTION 'backup_reader: may change the list of files';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
             WHERE has_function_privilege(r, 'public.backup_auth_users()', 'EXECUTE') OR has_function_privilege(r, 'public.backup_auth_identities()', 'EXECUTE')) THEN
    RAISE EXCEPTION 'the account export is callable by the app';
  END IF;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224170000', 'backup_reader_access') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback:
--   BEGIN;
--   REVOKE SELECT (bucket_id, name, metadata) ON storage.objects FROM backup_reader;
--   REVOKE USAGE ON SCHEMA storage FROM backup_reader;
--   DROP FUNCTION public.backup_auth_users();
--   DROP FUNCTION public.backup_auth_identities();
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224170000';
--   COMMIT;
